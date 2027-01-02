import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';


import {
    binaries,
    appDataDir,
    outputBaseDir,
    BIN_DIR,
    TMP_DIR,
    OUT_DIR,
    binariesPath,
} from '../variables.js';

import SimpleStorage from '../storage.js';
const storage = new SimpleStorage('video-tools-config.json');


const isWin = process.platform === 'win32';
const nullDevice = isWin ? 'NUL' : '/dev/null';

// Helper to parse flexible time formats into seconds
function parseTimeToSeconds(timeStr) {
  const parts = timeStr.split(':').map(Number);

  if (parts.some(isNaN)) return null;

  if (parts.length === 3) {
    // HH:MM:SS
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    // MM:SS
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  } else if (parts.length === 1) {
    // Seconds only
    return parts[0];
  }

  return null;
}

// Format time as HH:MM:SS
function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [h, m, s].map(v => v.toString().padStart(2, '0')).join(':');
}

// Improved audio bitrate calculation
// Minimum audio bitrate that still produces intelligible speech. Calibrated
// against a real reference encode (18.26 h source squeezed into ~100 MB with
// SVT-AV1 + Opus): its Opus track runs ~3.6-4.3 kbps wherever there is
// actual sound, so ~4 kbps is the intelligibility limit. Anything below is
// inaudible mush and only steals bits from the video.
const AUDIO_MIN_INTELLIGIBLE_KBPS = 4;

function calculateAudioBitrate(totalBitrateKbps, isPriority, isStereo) {
  // Base bitrate from priority and total bitrate
  let baseBitrate;

  if (isPriority) {
    // Audio priority: 20-40% of the total bitrate
    baseBitrate = Math.min(192, Math.max(16, totalBitrateKbps * 0.24));
  } else {
    // Video priority: 5-15% of the total bitrate. Floor calibrated against
    // a real reference encode (18.26 h source squeezed into ~100 MB with
    // SVT-AV1 + Opus): its Opus track runs ~3.6-4.3 kbps wherever there is
    // actual sound, so ~4 kbps is the intelligibility limit. Anything below
    // is inaudible mush and only steals bits from the video.
    const basePercentage = totalBitrateKbps / 1000;
    baseBitrate = Math.min(128, Math.max(4, totalBitrateKbps * basePercentage));
  }

  // Adjust for stereo (40-60% increase instead of 100%)
  if (isStereo) {
    baseBitrate *= 1.3;
  }

  // Clamp to reasonable min/max values. NOT floored to whole kbps: the
  // exact fractional value survives into the bps figure passed to ffmpeg
  // (same reasoning as the video bitrate). The 4 kbps minimum is the same
  // reference-calibrated intelligibility limit as above; with stereo the
  // 1.3x channel factor lands it at ~5.2 kbps.
  return Math.min(192, Math.max(4, baseBitrate));
}

// ---------------------------------------------------------------------------
// Output formats
// ---------------------------------------------------------------------------
// Single source of truth for every output format. To add a new format:
//   1. Add an entry to FORMATS.
//   2. If the codec accepts a speed parameter, add a case in speedFlags()
//      (and in firstPassSpeedFlags() if pass 1 accepts it too).
//   3. If it should be auto-picked, add a row to AUTO_FORMAT_BY_BITRATE.
const FORMATS = {
  mp4:           { videoCodec: 'libx264',    audioCodec: 'aac',     ext: 'mp4',  twoPass: true },
  mp4Hevc:       { videoCodec: 'libx265',    audioCodec: 'aac',     ext: 'mp4',  twoPass: true },
  mp4HevcNVIDIA: { videoCodec: 'hevc_nvenc', audioCodec: 'aac',     ext: 'mp4',  twoPass: false },
  webm:          { videoCodec: 'libvpx-vp9', audioCodec: 'libopus', ext: 'webm', twoPass: true },
  webmAv1:       { videoCodec: 'libaom-av1', audioCodec: 'libopus', ext: 'webm', twoPass: true },
  'webmSVT-Av1': { videoCodec: 'libsvtav1',  audioCodec: 'libopus', ext: 'webm', twoPass: true },
  webmAv1NVIDIA: { videoCodec: 'av1_nvenc',  audioCodec: 'libopus', ext: 'webm', twoPass: false },
  webmAv1Intel:  { videoCodec: 'av1_qsv',    audioCodec: 'libopus', ext: 'webm', twoPass: false },
  webmAv1AMD:    { videoCodec: 'av1_amf',    audioCodec: 'libopus', ext: 'webm', twoPass: false },
  av1:           { videoCodec: 'libaom-av1', audioCodec: 'libopus', ext: 'mkv',  twoPass: true },
};

// Which source audio codecs each container accepts when keeping the original
// audio track untouched (-c:a copy). null = any codec. Keep in sync with
// AUDIO_COPY_CONTAINER in frontend/ToolCompressor/compressor.js.
const AUDIO_COPY_CONTAINER = {
  mp4:  ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac'],
  webm: ['opus', 'vorbis'],
  mkv:  null,
};

function containerForFormat(fmt) {
  if (!fmt) return null;
  if (fmt.startsWith('mp4')) return 'mp4';
  if (fmt.startsWith('webm')) return 'webm';
  if (fmt === 'av1') return 'mkv';
  return null;
}

// Auto format selection when the user leaves it on "Auto": the first row
// whose bitrate ceiling covers the video bitrate wins.
const AUTO_FORMAT_BY_BITRATE = [
  { maxVideoBitrate: 500, format: 'webmSVT-Av1' },
  { maxVideoBitrate: 1000, format: 'mp4Hevc' },
  { maxVideoBitrate: Infinity, format: 'mp4' },
];

function pickOutputFormat(selected, videoBitrate) {
  if (selected) return selected;
  return AUTO_FORMAT_BY_BITRATE.find(row => videoBitrate < row.maxVideoBitrate).format;
}

// ---------------------------------------------------------------------------
// Processing speed
// ---------------------------------------------------------------------------
// Speed as a percentage: 0 = best quality/slowest, 100 = fastest/lower
// quality. Legacy values (old 1-4 scale, sent as strings by the previous UI)
// are normalized: 1 -> 0%, 2 -> 33%, 3 -> 66%, 4 -> 100%. Anything else
// non-numeric (null = Auto) uses the bitrate-based formula.
function normalizeProcessingSpeed(raw, videoBitrate) {
  let pct = raw;
  if (typeof pct === 'string' && /^[1-4]$/.test(pct)) {
    pct = Math.round(((Number(pct) - 1) / 3) * 100);
  } else if (pct !== null && pct !== undefined && pct !== '') {
    pct = Number(pct);
  }
  if (!Number.isFinite(pct)) {
    // Auto: slow presets for small target bitrates, fast for large ones
    pct = Math.floor(videoBitrate / 100) * 25;
  }
  return Math.max(0, Math.min(100, Math.round(pct)));
}

// Per-codec speed ranges: in all of them a LOWER value means MORE quality
// and slower encoding. pct 0 = slowest/best, pct 100 = fastest.
const X264_PRESETS = ['veryslow', 'slower', 'slow', 'medium', 'fast', 'faster', 'veryfast', 'superfast', 'ultrafast'];
// av1_qsv accepts the x264-style preset names, minus the two extremes (7).
const QSV_PRESETS = ['veryslow', 'slower', 'slow', 'medium', 'fast', 'faster', 'veryfast'];
// av1_amf only offers three quality levels via -quality.
const AMF_QUALITY = ['quality', 'balanced', 'speed'];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// Second-pass speed flags for a codec. THIS IS THE PLACE to add or tweak
// codec flags: push the tokens here and they reach every encode command.
function speedFlags(videoCodec, pct, videoBitrateBps) {
  switch (videoCodec) {
    case 'libvpx-vp9':
      return [
        '-row-mt', '1',
        '-quality', pct < 15 ? 'best' : 'good',
        '-cpu-used', String(Math.round((pct / 100) * 5)),
        '-tile-columns', String(clamp(Math.round((pct / 100) * 4), 1, 4)),
      ];
    case 'libaom-av1':
      return ['-cpu-used', String(Math.round((pct / 100) * 8))];
    case 'libsvtav1':
      return ['-preset', String(2 + Math.round((pct / 100) * 10))];
    case 'hevc_nvenc':
    case 'av1_nvenc':
      // CBR hard limit at the target video bitrate (exact bps)
      return ['-preset', `p${1 + Math.round((pct / 100) * 6)}`, '-rc', 'cbr', '-maxrate', String(videoBitrateBps)];
    case 'av1_qsv':
      return ['-preset', QSV_PRESETS[Math.round((pct / 100) * (QSV_PRESETS.length - 1))]];
    case 'av1_amf':
      return ['-quality', AMF_QUALITY[Math.round((pct / 100) * (AMF_QUALITY.length - 1))]];
    case 'libx264':
    case 'libx265':
      return ['-preset', X264_PRESETS[Math.round((pct / 100) * (X264_PRESETS.length - 1))]];
    default:
      return [];
  }
}

// Pass 1 (analysis) only accepts speed flags from some codecs. For aom the
// analysis pass always runs faster (+3) without hurting the final quality.
function firstPassSpeedFlags(videoCodec, pct) {
  switch (videoCodec) {
    case 'libvpx-vp9':
    case 'libx264':
    case 'libx265':
      return speedFlags(videoCodec, pct);
    case 'libaom-av1':
      return ['-cpu-used', String(Math.min(8, Math.round((pct / 100) * 8) + 3))];
    default:
      return [];
  }
}

// Automatic target resolution: highest height the video bitrate can sustain,
// never above the source height.
const RESOLUTION_LADDER = [
  { minVideoBitrate: 3000, height: 2160 },
  { minVideoBitrate: 2000, height: 1440 },
  { minVideoBitrate: 800, height: 1080 },
  { minVideoBitrate: 400, height: 720 },
  { minVideoBitrate: 200, height: 480 },
  { minVideoBitrate: 20, height: 360 },
  { minVideoBitrate: 0, height: 240 },
];

function autoTargetHeight(videoBitrate, sourceHeight) {
  const factor = RESOLUTION_LADDER.find(f => videoBitrate >= f.minVideoBitrate);
  return Math.min(factor ? factor.height : 360, sourceHeight);
}

async function generateCompressionFFmpegCommands(videoInfo, userSettings) {
  if (videoInfo == null) {
    return "No videoInfo";
  }

  // Number() + default: guards against a missing/corrupted stored value
  // (fresh installs before the shared-storage fix) instead of crashing on
  // .toString() of undefined.
  const OutputFolderNum = Number(storage.get('OutputFolderNum')) || 0;
  const OutputFolder = path.join(outputBaseDir, OutputFolderNum.toString());
  storage.set('OutputFolderNum', OutputFolderNum + 1);

  const baseName = path.basename(videoInfo.path, path.extname(videoInfo.path));

  // ---- Trim (optional) -----------------------------------------------------
  // When the user passes a range in HH:MM:SS-HH:MM:SS format. Invalid ranges
  // are ignored (full video is compressed).
  let cutStart = 0;
  let durationSec = videoInfo.duration;
  if (userSettings.cutRange) {
    const [startStr, endStr] = userSettings.cutRange.split('-');
    const start = parseTimeToSeconds(startStr);
    const end = parseTimeToSeconds(endStr);
    if (start >= 0 && end > start && end <= videoInfo.duration) {
      cutStart = start;
      durationSec = end - start;
    }
  }

  // ---- Target size -> bitrates ----------------------------------------------
  const targetBytes = userSettings.objectiveMB * 1024 * 1024;
  const totalBitrateKbps = (targetBytes * 8) / durationSec / 1000;

  // Audio bitrate for the re-encode case; also drives the auto-format choice
  // below (the provisional video bitrate decides which codec Auto picks).
  // The explicit "no audio" option skips the calculation entirely: the video
  // keeps the whole budget, and Auto sees that full budget too.
  const noAudioRequested = !!userSettings.audioNone;
  const reencodeAudioBitrate = noAudioRequested ? 0 : calculateAudioBitrate(
    totalBitrateKbps,
    userSettings.audioIsPriority,
    userSettings.audioIsStereo
  );
  const provisionalVideoBitrate = Math.floor(Math.max(10, totalBitrateKbps - reencodeAudioBitrate) * 0.95);

  // ---- Format, codec and processing speed ------------------------------------
  const outputFormat = pickOutputFormat(userSettings.outputFormat, provisionalVideoBitrate);
  const format = FORMATS[outputFormat] || FORMATS.webm;

  // ---- Audio mode: keep original ----------------------------------------------
  // audioIsOriginal copies the source audio track untouched (-c:a copy)
  // instead of re-encoding it. Only possible when the target container
  // supports the source codec (MP4 rejects Opus/Vorbis, WebM only takes
  // Opus/Vorbis, MKV takes anything); otherwise the audio is re-encoded as
  // usual, so an incompatible request degrades gracefully.
  const container = containerForFormat(outputFormat);
  const allowedAudio = container ? AUDIO_COPY_CONTAINER[container] : null;
  const sourceAudioCodec = (videoInfo.audioCodec || '').toLowerCase();
  // `let`: the tiny-budget degradation below may switch a "keep original"
  // request to a floor-bitrate re-encode so the track survives at all.
  let keepOriginalAudio = !!userSettings.audioIsOriginal
    && !noAudioRequested
    && !!videoInfo.hasAudio
    && (allowedAudio === null || allowedAudio.includes(sourceAudioCodec));
  // Exact audio figure in bps as well: the re-encode calculation keeps its
  // kbps-scale floors but no longer floors the result, and a copied
  // original track subtracts its probed bitrate rounded to the bit.
  const rawSourceAudioBps = Math.round(videoInfo.audioBitrate || 0);
  const sourceAudioBps = rawSourceAudioBps > 0 ? rawSourceAudioBps : 128000;

  let audioBitrateBps = noAudioRequested
    ? 0
    : keepOriginalAudio
      ? sourceAudioBps
      : Math.round(reencodeAudioBitrate * 1000);
  const audioChannels = userSettings.audioIsStereo ? 2 : 1;

  // ---- Tiny budgets ----------------------------------------------------------
  // Very long recordings squeezed into a few MB can demand a total bitrate
  // so low that even the minimum audio floor would cost a large share of
  // the ENTIRE budget, and the old 10 kbps video floor inflated the output
  // well past the target size. When the audio leaves the video with less
  // than 2 kbps the audio is dropped entirely so the video keeps the whole
  // budget. The encoders accept such low video bitrates (verified down to
  // 1 kbps).
  const MIN_VIDEO_LEFT_BPS = 2000;
  let audioDropped = false;
  if (noAudioRequested) {
    // Explicit "no audio" choice from the advanced options: the video keeps
    // the whole bitrate budget. This is the intended way to hand every bit
    // to the video when even the minimum audio floor is more than wanted.
    audioDropped = true;
  } else if (totalBitrateKbps * 1000 - audioBitrateBps < MIN_VIDEO_LEFT_BPS) {
    // The audio demand does not fit. Before dropping a track the user
    // explicitly asked for (any quality except Auto asks for audio),
    // degrade it to the calibrated intelligibility floor — same reference
    // as calculateAudioBitrate. Only drop when even the floor cannot fit.
    const degradedAudioBps = Math.round(
      AUDIO_MIN_INTELLIGIBLE_KBPS * (audioChannels === 2 ? 1.3 : 1) * 1000
    );
    if (totalBitrateKbps * 1000 - degradedAudioBps >= MIN_VIDEO_LEFT_BPS) {
      console.warn(
        `[Compressor] Requested audio bitrate (${audioBitrateBps} bps, ` +
        `${keepOriginalAudio ? 'original copy' : 're-encode'}) does not fit the ` +
        `${totalBitrateKbps.toFixed(2)} kbps budget: degrading the audio to the ` +
        `${degradedAudioBps} bps intelligibility floor instead of dropping it.`
      );
      audioBitrateBps = degradedAudioBps;
      keepOriginalAudio = false;
    } else {
      audioDropped = true;
      audioBitrateBps = 0;
      console.warn(
        `[Compressor] Target bitrate (${totalBitrateKbps.toFixed(2)} kbps total) is too low to fit ` +
        `an audio track (${audioChannels === 2 ? 'stereo' : 'mono'}, would leave less than ` +
        `${MIN_VIDEO_LEFT_BPS / 1000} kbps for video): dropping the audio track.`
      );
    }
  }

  // Video gets what is left of the budget (5% safety margin), as an exact
  // bit-per-second figure: ffmpeg receives it without the "k" suffix
  // (-b:v 9235 instead of -b:v 9k), so nothing is lost to kbps rounding —
  // at tiny targets that rounding is a double-digit percentage of the
  // budget. Floor: 2 kbps while audio is present (anything lower triggers
  // the audio drop above); 1 kbps without audio — both verified to encode.
  const videoBitrateBps = audioDropped
    ? Math.max(1000, Math.floor(totalBitrateKbps * 1000 * 0.95))
    : Math.max(2000, Math.floor((totalBitrateKbps * 1000 - audioBitrateBps) * 0.95));
  // kbps figures for the resolution/speed thresholds and the UI summary.
  const videoBitrate = Math.round(videoBitrateBps / 1000);
  const audioBitrate = Math.round(audioBitrateBps / 1000);

  // ---- Resolution ------------------------------------------------------------
  const targetHeight = userSettings.resolution || autoTargetHeight(videoBitrate, videoInfo.height);
  const targetWidth = Math.round(targetHeight * (videoInfo.width / videoInfo.height));

  let processingSpeed = normalizeProcessingSpeed(userSettings.processingSpeed, videoBitrate);
  if (processingSpeed === 0 && outputFormat === 'webmSVT-Av1') {
    // SVT-AV1 presets 0-1 take absurd amounts of time; keep the slowest
    // usable preset even at 0% (9% maps to preset 3).
    processingSpeed = 9;
  }

  // Two passes: 'si' and 'auto' use the format capability, anything else
  // (missing, 'disabled', unknown) means single pass — double pass is OFF
  // unless the user explicitly asks for it.
  const doublePassSetting = userSettings.doublePass;
  const twoPasses = (doublePassSetting === 'si' || doublePassSetting === 'auto') && format.twoPass;

  // ---- Segmentation (parked) ---------------------------------------------------
  // Splitting long encodes into segments is parked for now: modern codecs and
  // hardware make it unnecessary. The plumbing stays so it can be re-enabled
  // with a real segmentDuration and shouldSegment = true.
  const segmentDuration = 99999999999;
  const shouldSegment = false;
  const numSegments = shouldSegment ? Math.ceil(durationSec / segmentDuration) : 1;

  // ---- Command building --------------------------------------------------------
  // Every command is assembled as an array of tokens joined with spaces, so
  // inserting a flag is a one-line change in the right section. Flags that
  // must reach ALL encodes (both passes) can simply be pushed into
  // extraVideoFlags / extraOutputFlags below.
  const threads = os.cpus().length;
  const passlogFile = path.join(OutputFolder, 'passlog');

  // Extra video flags applied to every encode command (both passes).
  // Example: extraVideoFlags.push('-tune', 'film');
  const extraVideoFlags = [];
  // Extra flags applied right before the output file of every encode.
  // Example: extraOutputFlags.push('-movflags', '+faststart');
  const extraOutputFlags = [];

  // Tiny-budget long GOP: at very low video bitrates the encoder default
  // keyframe interval (~11 s for SVT-AV1) burns a large share of the budget
  // on keyframes — measured at 240p with real fixed-camera footage: ~45% of
  // the video budget with the default GOP, ~6% with a 2-minute GOP. When
  // the video bitrate is small, stretch the keyframe interval so the bits
  // go to actual picture instead. It stays periodic (never scene-cut-free
  // multi-minute GOPs): a 20-minute GOP was measured to make players choke
  // on every seek, while ~90 s keeps scrubbing usable.
  const LONG_GOP_MAX_VIDEO_BPS = 100000;
  const LONG_GOP_SECONDS = 90;
  if (videoBitrateBps > 0 && videoBitrateBps < LONG_GOP_MAX_VIDEO_BPS) {
    const sourceFps = Math.max(1, Math.round(Number(videoInfo.fps) || 30));
    const gopFrames = Math.max(1, Math.round(LONG_GOP_SECONDS * sourceFps));
    extraVideoFlags.push('-g', String(gopFrames));
    console.warn(
      `[Compressor] Video bitrate (${videoBitrateBps} bps) is very low: ` +
      `extending the keyframe interval to ~${LONG_GOP_SECONDS} s (GOP of ` +
      `${gopFrames} frames) so keyframes do not eat the budget.`
    );
  }

  // One encode command: second pass when `pass` is 2, single-pass encode
  // (used by the preview) when `pass` is null.
  const buildEncodeCommand = (startTime, duration, output, pass) => {
    const args = [
      'ffmpeg', '-hwaccel', 'auto',
      '-ss', formatTime(cutStart + startTime),
      '-t', String(duration),
      '-i', `"${videoInfo.path}"`,
      '-c:v', format.videoCodec,
      '-b:v', String(videoBitrateBps),
    ];
    if (pass != null) {
      args.push('-pass', String(pass), '-passlogfile', `"${passlogFile}"`);
    }
    args.push(
      '-vf', `"scale=-2:${targetHeight}"`,
      '-threads', String(threads),
      ...extraVideoFlags,
      ...speedFlags(format.videoCodec, processingSpeed, videoBitrateBps),
    );
    if (audioDropped) {
      // Explicit no-audio option, or budget too small for any audio track
      // (see the tiny-budget section)
      args.push('-an');
    } else if (keepOriginalAudio) {
      // Keep the source audio track as-is (no re-encode, no channel remix)
      args.push('-c:a', 'copy');
    } else {
      args.push(
        '-c:a', format.audioCodec,
        '-b:a', String(audioBitrateBps),
        '-ac', String(audioChannels),
      );
      if (format.audioCodec === 'libopus') {
        args.push('-compression_level', '10');
      }
    }
    args.push(...extraOutputFlags, '-y', `"${output}"`);
    return args.join(' ');
  };

  // Analysis pass (pass 1): video only, output discarded
  const buildFirstPassCommand = () => {
    const args = [
      'ffmpeg', '-y', '-hwaccel', 'auto',
      '-ss', formatTime(cutStart),
      '-t', String(durationSec),
      '-i', `"${videoInfo.path}"`,
      '-c:v', format.videoCodec,
      '-b:v', String(videoBitrateBps),
      '-pass', '1',
      '-passlogfile', `"${passlogFile}"`,
      '-vf', `"scale=-2:${targetHeight}"`,
      '-threads', String(threads),
      ...extraVideoFlags,
      ...firstPassSpeedFlags(format.videoCodec, processingSpeed),
      '-an',
      '-f', format.ext, nullDevice,
    ];
    return args.join(' ');
  };

  // Preview: a short single-pass encode of a fixed (or random) window
  const buildPreviewCommand = () => {
    const previewStart = userSettings.PreviewStartTime
      ? Math.min(Math.max(userSettings.PreviewStartTime, 0), durationSec - 10) // clamp
      : Math.max(0, Math.random() * (durationSec - 10));
    const previewFile = path.join(OutputFolder, `${baseName}_preview.${format.ext}`);
    return {
      type: 'preview',
      command: buildEncodeCommand(previewStart, 10, previewFile, null),
      outputFile: previewFile,
      startPreviewTime: previewStart,
    };
  };

  // ---- Command list --------------------------------------------------------------
  const commands = [];

  // Pass 1 must always precede the encode commands when two-pass is on
  if (twoPasses) {
    commands.push({
      type: 'first-pass',
      command: buildFirstPassCommand(),
    });
  }

  // One encode command per segment (a single one while segmentation is parked)
  const baseOutputName = `${baseName}_compressed`;
  const segmentFiles = [];
  for (let i = 0; i < numSegments; i++) {
    const startTime = i * segmentDuration;
    const segmentDurationActual = Math.min(segmentDuration, durationSec - startTime);
    const segmentNum = i + 1;
    const outputFile = numSegments > 1
      ? path.join(OutputFolder, `${baseOutputName}_part${segmentNum}.${format.ext}`)
      : path.join(OutputFolder, `${baseOutputName}.${format.ext}`);
    segmentFiles.push(outputFile);

    commands.push({
      type: 'second-pass',
      segment: segmentNum,
      startTime,
      duration: segmentDurationActual,
      command: buildEncodeCommand(startTime, segmentDurationActual, outputFile, twoPasses ? 2 : null),
    });
  }

  // Concatenate the segments when segmentation is used
  let finalOutput;
  if (shouldSegment && numSegments > 1) {
    finalOutput = path.join(OutputFolder, `${baseOutputName}_FINAL.${format.ext}`);

    if (format.ext === 'webm' || format.ext === 'mkv') {
      commands.push({
        type: 'merge',
        command: `mkvmerge -o "${finalOutput}" ${segmentFiles.map(f => `"${f}"`).join(' + ')}`,
      });
    } else {
      // For MP4: use the concat demuxer
      const listFile = path.join(outputBaseDir, 'filelist.txt');
      const fileListContent = segmentFiles.map(f => `file '${f}'`).join('\n');
      commands.push({
        type: 'create-list',
        command: `echo ${fileListContent.replace(/\n/g, '\\n')} > "${listFile}"`,
        content: fileListContent,
      });
      commands.push({
        type: 'merge',
        command: `ffmpeg -f concat -safe 0 -i "${listFile}" -c copy "${finalOutput}"`,
      });
    }
  } else {
    finalOutput = path.join(OutputFolder, `${baseOutputName}.${format.ext}`);
  }

  const preview = buildPreviewCommand();

  return {
    id: OutputFolderNum,
    commands,
    settings: {
      videoBitrate,
      videoBitrateBps,
      audioBitrate,
      audioBitrateBps,
      audioDropped,
      audioOriginal: keepOriginalAudio,
      resolution: `${targetWidth}x${targetHeight}`,
      processingSpeed,
      numSegments,
      segmentDuration,
      totalDuration: durationSec,
      targetSizeMB: userSettings.objectiveMB,
      outputFormat,
      finalOutput,
      startPreviewTime: preview.startPreviewTime,
      doublePass: twoPasses
    },
    previewCommand: preview,
    videoInfo
  };
}

export { generateCompressionFFmpegCommands };
