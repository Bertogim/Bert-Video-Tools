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

async function generateCompressionFFmpegCommands(videoInfo, userSettings) {
  if (videoInfo == null) {
    return "No videoInfo";
  }

  const OutputFolderNum = storage.get('OutputFolderNum');
  const OutputFolder = /*ensurePathExists(*/path.join(outputBaseDir, OutputFolderNum.toString())/*)*/;
  storage.set('OutputFolderNum', OutputFolderNum + 1)

  // Format time as HH:MM:SS
  const formatTime = (seconds) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return [h, m, s].map(v => v.toString().padStart(2, '0')).join(':');
  };


  // Improved audio bitrate calculation
  function calculateAudioBitrate(totalBitrateKbps, isPriority, isStereo) {
    // Base bitrate from priority and total bitrate
    let baseBitrate;

    if (isPriority) {
      // Audio priority: 20-40% of the total bitrate
      baseBitrate = Math.min(192, Math.max(16, totalBitrateKbps * 0.24));
    } else {
      // Video priority: 5-15% of the total bitrate
      const basePercentage = totalBitrateKbps / 1000;
      baseBitrate = Math.min(128, Math.max(8, totalBitrateKbps * basePercentage));
    }

    // Adjust for stereo (40-60% increase instead of 100%)
    if (isStereo) {
      baseBitrate *= 1.3;
    }

    // Clamp to reasonable min/max values
    return Math.floor(Math.min(192, Math.max(6, baseBitrate)));
  }



  // Base file name (without extension)
  const baseName = path.basename(videoInfo.path, path.extname(videoInfo.path));

  // Initial calculations
  let durationSec = videoInfo.duration;

  // Trim (optional)
  let cutStart = 0;
  let cutEnd = durationSec;
  // When the user passes a range in HH:MM:SS-HH:MM:SS format
  if (userSettings.cutRange) {
    const [startStr, endStr] = userSettings.cutRange.split('-');
    cutStart = parseTimeToSeconds(startStr);
    cutEnd = parseTimeToSeconds(endStr);

    if (cutStart >= 0 && cutEnd > cutStart && cutEnd <= videoInfo.duration) {
      durationSec = cutEnd - cutStart;
    } else {
      // ignore invalid ranges
      cutStart = 0;
      cutEnd = videoInfo.duration;
    }
  }

  // Continue with the initial calculations
  const targetBytes = userSettings.objectiveMB * 1024 * 1024;
  const totalBitrateKbps = (targetBytes * 8) / durationSec / 1000;

  // Audio calculation
  const audioBitrate = calculateAudioBitrate(
    totalBitrateKbps,
    userSettings.audioIsPriority,
    userSettings.audioIsStereo
  );
  const audioChannels = userSettings.audioIsStereo ? 2 : 1;

  // Video bitrate
  const videoBitrate = Math.floor(Math.max(10, totalBitrateKbps - audioBitrate) * 0.95);

  // Automatic resolution
  let targetHeight = userSettings.resolution;
  if (!targetHeight) {
    const resolutionFactors = [
      { minBitrate: 3000, height: 2160 },
      { minBitrate: 2000, height: 1440 },
      { minBitrate: 800, height: 1080 },
      { minBitrate: 400, height: 720 },
      { minBitrate: 200, height: 480 },
      { minBitrate: 20, height: 360 },
      { minBitrate: 0, height: 240 }
    ];

    const factor = resolutionFactors.find(f => videoBitrate >= f.minBitrate);
    targetHeight = factor ? Math.min(factor.height, videoInfo.height) : 360;
  }

  // Compute width keeping the aspect ratio
  const aspectRatio = videoInfo.width / videoInfo.height;
  const targetWidth = Math.round(targetHeight * aspectRatio);

  // Performance settings
  const availableThreads = os.cpus().length;
  let processingSpeed = userSettings.processingSpeed ||
    Math.max(1, Math.min(4, Math.floor(videoBitrate / 100)));





  // Determine output format and codecs
  let outputFormat = userSettings.outputFormat;

  if (!outputFormat) {
    if (videoBitrate < 500) {
      outputFormat = 'webmSVT-Av1';
    } else if (videoBitrate < 1000) {
      outputFormat = 'mp4Hevc';
    } else {
      outputFormat = 'mp4';
    }
  }

  if (processingSpeed === 1 && outputFormat == "webmSVT-Av1") {
    processingSpeed = 2;
  }

  let videoCodec = 'libvpx-vp9';
  let audioCodec = 'libopus';
  let fileExtension = 'webm';
  let formatSupportsTwoPass = true;

  if (outputFormat === 'webmAv1') {
    videoCodec = 'libaom-av1';
  } else if (outputFormat === 'webmAv1NVIDIA') {
    videoCodec = 'av1_nvenc';
    formatSupportsTwoPass = false;
  } else if (outputFormat === 'webmAv1Intel') {
    videoCodec = 'av1_qsv';
    formatSupportsTwoPass = false;
  } else if (outputFormat === 'webmAv1AMD') {
    videoCodec = 'av1_amf';
    formatSupportsTwoPass = false;
  } else if (outputFormat === 'webmSVT-Av1') {
    videoCodec = 'libsvtav1';
  } else if (outputFormat === 'mp4') {
    videoCodec = 'libx264';
    audioCodec = 'aac';
    fileExtension = 'mp4';
  } else if (outputFormat === 'mp4Hevc') {
    videoCodec = 'libx265';
    audioCodec = 'aac';
    fileExtension = 'mp4';
  } else if (outputFormat === 'mp4HevcNVIDIA') {
    videoCodec = 'hevc_nvenc';
    audioCodec = 'aac';
    fileExtension = 'mp4';
    formatSupportsTwoPass = false;
  } else if (outputFormat === 'av1') {
    videoCodec = 'libaom-av1';
    audioCodec = 'libopus';
    fileExtension = 'mkv';
  }

  // Apply two-pass adjustment based on user preference
  const doublePassSetting = userSettings.doublePass || 'auto';
  let twoPasses;
  if (doublePassSetting === 'disabled') {
    twoPasses = false;
  } else if (doublePassSetting === 'si') {
    twoPasses = formatSupportsTwoPass;
  } else { // auto
    twoPasses = formatSupportsTwoPass;
  }

  // Video segmentation (30 minutes)
  let segmentDuration = 99999999999//1800; //Too complicated for now, and not really needed with the speed of modern codecs and hardware. Maybe add it later as an option.

  // Replace the segmentation logic in generateCompressionFFmpegCommands
  let shouldSegment = false;

  // For WebM, do not segment (single full pass)
  if (outputFormat.includes('webm')) {
    shouldSegment = false;
  }

  // Compute the number of segments
  const numSegments = shouldSegment ? Math.ceil(durationSec / segmentDuration) : 1;

  const generatePreviewCommand = () => {
    // Actual trim duration (or full video duration when there is no cutRange)
    const effectiveDuration = durationSec;
    const effectiveStart = cutStart;

    // Preview start time (inside the trimmed range or the full video)
    const startPreviewTime = userSettings.PreviewStartTime
      ? Math.min(Math.max(userSettings.PreviewStartTime, 0), effectiveDuration - 10) // clamp
      : Math.max(0, Math.random() * (effectiveDuration - 10));

    const previewFile = path.join(OutputFolder, `${path.basename(videoInfo.path, path.extname(videoInfo.path))}_preview.${fileExtension}`);

    return {
      type: 'preview',
      command: generateSecondPassCommand(effectiveStart + startPreviewTime, 10, previewFile, true),
      outputFile: previewFile,
      startPreviewTime: effectiveStart + startPreviewTime
    };
  };


  const generateSecondPassCommand = (startTime, segmentDurationActual, outputFile, noSecondPass) => {
    let secondPassCommand = `ffmpeg -hwaccel auto -ss ${formatTime(cutStart + startTime)} ` +
      `-t ${segmentDurationActual} -i "${videoInfo.path}" ` +
      `-c:v ${videoCodec} -b:v ${videoBitrate}k `;

    if (noSecondPass !== true) {
      secondPassCommand += `-pass 2 -passlogfile "${path.join(OutputFolder, 'passlog')}" `
    }
    secondPassCommand += `-vf "scale=-2:${targetHeight}" -threads ${availableThreads} `
    // Codec-specific parameters
    if (videoCodec === 'libvpx-vp9') {
      secondPassCommand += `-row-mt 1 -quality ${processingSpeed === 1 ? "best" : "good"} -cpu-used ${processingSpeed} -tile-columns ${processingSpeed} `;

    } else if (videoCodec === 'libaom-av1') {
      secondPassCommand += `-cpu-used ${processingSpeed} `;

    } else if (videoCodec === 'libsvtav1') {
      secondPassCommand += `-preset ${processingSpeed * 2 - 1} `;/*-crf ${processingSpeed * 19 - 18} */

    } else if (videoCodec === 'hevc_nvenc') {
      secondPassCommand += `-preset p${processingSpeed * 2 - 1} -rc cbr -maxrate ${videoBitrate}k `

    }

    secondPassCommand += `-c:a ${audioCodec} -b:a ${audioBitrate}k ` +
      `-ac ${audioChannels} `;

    if (audioCodec == "libopus") {
      secondPassCommand += `-compression_level 10 `;//${processingSpeed <= 2 ? 10 : Math.max(0, 12 - 2 * processingSpeed)} `
    }

    secondPassCommand += `-y "${outputFile}"`

    return secondPassCommand;
  }

  // Command generation
  const commands = [];

  // First-pass command (global)
  let firstPassCommand = `ffmpeg -y -hwaccel auto -ss ${formatTime(cutStart)} -t ${durationSec} -i "${videoInfo.path}" -c:v ${videoCodec} ` +
    `-b:v ${videoBitrate}k -pass 1 -passlogfile "${path.join(OutputFolder, 'passlog')}" -an ` +
    `-vf "scale=-2:${targetHeight}" -threads ${availableThreads} `;

  // Codec-specific parameters
  if (videoCodec === 'libvpx-vp9') {
    firstPassCommand += `-row-mt 1 -quality ${processingSpeed === 1 ? "best" : "good"} -cpu-used ${processingSpeed} -tile-columns ${processingSpeed} `;
  } else if (videoCodec === 'libaom-av1') {
    firstPassCommand += `-cpu-used ${processingSpeed + 3} `;
  }

  firstPassCommand += `-f ${fileExtension} ${nullDevice}`;

  // In the command generation section, modify:
  if (twoPasses == true && shouldSegment) {
    commands.push({
      type: 'first-pass',
      command: firstPassCommand
    });
  }

  // Generate dynamic file names
  const baseOutputName = `${baseName}_compressed`;
  const segmentFiles = [];

  let finalOutput = '';

  // Generate second-pass commands (modified)
  for (let i = 0; i < numSegments; i++) {
    const startTime = i * segmentDuration;
    const segmentDurationActual = Math.min(segmentDuration, durationSec - startTime);
    const segmentNum = i + 1;
    let outputFile = '';

    // For WebM without segmentation, use the final file directly
    if (numSegments > 1) {
      outputFile = path.join(OutputFolder, `${baseOutputName}_part${segmentNum}.${fileExtension}`);
    } else {
      outputFile = path.join(OutputFolder, `${baseOutputName}.${fileExtension}`);
      finalOutput = outputFile; // Use as the final output
    }

    segmentFiles.push(outputFile);

    const secondPassCommand = generateSecondPassCommand(startTime, segmentDurationActual, outputFile, !twoPasses)

    commands.push({
      type: 'second-pass',
      segment: segmentNum,
      startTime,
      duration: segmentDurationActual,
      command: secondPassCommand
    });
  }

  // Only add the concat command when segmentation is used
  if (shouldSegment && numSegments > 1) {
    finalOutput = path.join(OutputFolder, `${baseOutputName}_FINAL.${fileExtension}`);

    if (fileExtension === 'webm' || fileExtension === 'mkv') {
      const mergeFiles = segmentFiles.map(f => `"${f}"`).join(' + ');
      commands.push({
        type: 'merge',
        command: `mkvmerge -o "${finalOutput}" ${mergeFiles}`
      });
    } else {
      // For MP4: use the concat demuxer
      const listFile = path.join(outputBaseDir, 'filelist.txt');
      const fileListContent = segmentFiles.map(f => `file '${f}'`).join('\n');

      // Create the list file
      commands.push({
        type: 'create-list',
        command: `echo ${fileListContent.replace(/\n/g, '\\n')} > "${listFile}"`,
        content: fileListContent
      });

      // Concatenate files
      commands.push({
        type: 'merge',
        command: `ffmpeg -f concat -safe 0 -i "${listFile}" -c copy "${finalOutput}"`
      });
    }
  } else {
    finalOutput = path.join(OutputFolder, `${baseOutputName}.${fileExtension}`);
  }

  const previewCommand = generatePreviewCommand()

  return {
    id: OutputFolderNum,
    commands,
    settings: {
      videoBitrate,
      audioBitrate,
      resolution: `${targetWidth}x${targetHeight}`,
      processingSpeed,
      numSegments,
      segmentDuration,
      totalDuration: durationSec,
      targetSizeMB: userSettings.objectiveMB,
      outputFormat,
      finalOutput,
      startPreviewTime: previewCommand.startPreviewTime,
      doublePass: twoPasses
    },
    previewCommand: previewCommand,
    videoInfo
  };
}


export { generateCompressionFFmpegCommands };