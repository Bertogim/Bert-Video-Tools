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
} from './variables.js';

//import SimpleStorage from './storage.js';
//const storage = new SimpleStorage('video-tools-config.json');





// Measure the real bitrate of the first audio stream by counting the bytes
// of its packets over a short window inside the file. Needed because some
// containers/codecs (Matroska + Opus/Vorbis, for example) report the audio
// stream bit_rate as N/A, yet the size budget must subtract the real cost
// of a copied audio track. Resolves 0 when the measurement is not possible.
function measureAudioBitrateBps(ffprobePath, videoPath, durationSec) {
  return new Promise((resolve) => {
    // Sample a window in the middle of the file: starts at 30% and spans up
    // to 60 seconds, always fully inside the stream.
    let start = 0;
    if (durationSec > 90) {
      start = Math.min(durationSec * 0.3, durationSec - 65);
    }
    const windowSec = Math.max(5, Math.min(60, durationSec - start - 2));
    if (windowSec < 5) {
      resolve(0);
      return;
    }

    const args = [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'packet=pts_time,size',
      '-of', 'csv=p=0',
      '-read_intervals', `${start.toFixed(2)}%+${Math.ceil(windowSec)}`,
      videoPath
    ];

    const probe = spawn(ffprobePath, args, { windowsHide: true });
    let stdout = '';

    probe.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    probe.on('error', () => resolve(0));
    probe.on('close', () => {
      // Lines look like "12.345000,307" (pts_time,size); the timestamp may
      // be missing, so take the size from the last field of each line.
      let totalBytes = 0;
      let firstPts = null;
      let lastPts = null;
      for (const line of stdout.split('\n')) {
        const parts = line.split(',');
        const size = parseInt(parts[parts.length - 1], 10);
        if (!Number.isFinite(size) || size <= 0) continue;
        totalBytes += size;
        const pts = parseFloat(parts[0]);
        if (Number.isFinite(pts)) {
          if (firstPts === null) firstPts = pts;
          lastPts = pts;
        }
      }
      if (totalBytes <= 0) {
        resolve(0);
        return;
      }
      // Prefer the real time span covered by the packets; fall back to the
      // requested window when the timestamps are missing or unusable.
      let span = (firstPts !== null && lastPts !== null) ? lastPts - firstPts : 0;
      if (!Number.isFinite(span) || span < 1) span = windowSec;
      resolve(Math.round((totalBytes * 8) / span));
    });
  });
}

// Fallback for recordings that carry no duration metadata at all (OBS
// stream captures and interrupted recordings, for example): ffprobe finds
// no format/stream duration for them. Scanning the video packets and
// taking the highest timestamp yields the real duration; the packet count
// doubles as the frame count, which such files do not report either.
// Resolves null when the scan cannot produce a usable duration. The scan
// is a linear demux pass without decoding (a few seconds per GB).
function measureDurationByPacketScan(ffprobePath, videoPath) {
  return new Promise((resolve) => {
    console.log(`[FFprobe] No duration metadata, scanning packets: ${path.basename(videoPath)}`);
    const args = [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time',
      '-of', 'csv=p=0',
      videoPath,
    ];

    const probe = spawn(ffprobePath, args, { windowsHide: true });
    let lastPts = 0;
    let frames = 0;
    let pending = '';

    probe.stdout.on('data', (data) => {
      // Stream line by line: buffering the whole CSV of a multi-hour
      // recording would needlessly pile up hundreds of megabytes.
      pending += data.toString();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        frames += 1;
        const pts = parseFloat(line);
        if (Number.isFinite(pts) && pts > lastPts) lastPts = pts;
      }
    });
    probe.on('error', () => resolve(null));
    probe.on('close', () => {
      if (lastPts > 0) {
        console.log(`[FFprobe] Real duration scanned from packets: ${lastPts.toFixed(2)} s (${frames} frames)`);
        resolve({ duration: lastPts, frames });
      } else {
        resolve(null);
      }
    });
  });
}

async function getVideoInfo(videoPath) {
  /*
  {
      "filename": "video.mp4",
      "duration": 120.04,
      "size": 105000000,
      "bitrate": 7000000,
      "codec": "h264",
      "width": 1920,
      "height": 1080,
      "fps": 29.97,
      "totalFrames": 3596
  }
  */

  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    const ffprobePath = path.join(binariesPath, isWindows ? 'ffprobe.exe' : 'ffprobe');

    const args = [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      videoPath
    ];

    const ffprobe = spawn(ffprobePath, args, { windowsHide: true });

    let stdout = '';
    let stderr = '';

    ffprobe.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    ffprobe.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    ffprobe.on('error', (error) => {
      console.error('[FFprobe spawn error]', error);
      reject(error);
    });

    ffprobe.on('close', async (code) => {
      if (code !== 0) {
        console.error('[FFprobe error]', stderr);
        console.error('[FFprobe error] Command:', `${ffprobePath} ${args.join(' ')}`);
        console.error('[FFprobe error] Exit code:', code);
        console.error('[FFprobe error] Raw stderr:', stderr);
        reject(stderr || `FFprobe exited with code ${code}`);
        return;
      }

      let result = null;
      try {
        const info = JSON.parse(stdout);
        const videoStream = info.streams.find(s => s.codec_type === 'video');
        const audioStream = info.streams.find(s => s.codec_type === 'audio');

        // Handle different duration formats. NaN-safe: ffprobe prints "N/A"
        // when a duration is missing, which is truthy as a string and used
        // to turn the duration into NaN.
        const firstPositive = (...values) => {
          for (const value of values) {
            const n = parseFloat(value);
            if (Number.isFinite(n) && n > 0) return n;
          }
          return 0;
        };
        let duration = firstPositive(info.format.duration, videoStream?.duration);
        if (duration === 0 && videoStream?.tags?.DURATION) {
          // Handle HH:MM:SS.mmm format
          const timeParts = videoStream.tags.DURATION.split(':');
          if (timeParts.length === 3) {
            const parsed = parseFloat(timeParts[0]) * 3600 +
              parseFloat(timeParts[1]) * 60 +
              parseFloat(timeParts[2]);
            if (Number.isFinite(parsed) && parsed > 0) duration = parsed;
          }
        }

        // Handle file size
        let size = 0;
        if (info.format.size) {
          size = parseInt(info.format.size);
        } else if (info.format.tags && info.format.tags.FILESIZE) {
          size = parseInt(info.format.tags.FILESIZE);
        }

        // Compute bitrate when it is not available
        let bitrate = 0;
        if (info.format.bit_rate) {
          bitrate = parseInt(info.format.bit_rate);
        } else if (size > 0 && duration > 0) {
          bitrate = Math.round((size * 8) / duration);
        }

        // Detect FPS in a more robust way
        let fps = 0;
        if (videoStream?.r_frame_rate) {
          try {
            const [num, den] = videoStream.r_frame_rate.split('/');
            fps = den ? parseInt(num) / parseInt(den) : parseFloat(num);
          } catch (e) {
            fps = parseFloat(videoStream.r_frame_rate) || 0;
          }
        }

        // NaN-safe audio bitrate: Matroska reports "N/A", which parseInt
        // turns into NaN instead of 0.
        const parsedAudioBitrate = parseInt(audioStream?.bit_rate, 10);
        const audioBitrate = Number.isFinite(parsedAudioBitrate) ? Math.max(0, parsedAudioBitrate) : 0;

        result = {
          filename: path.basename(videoPath),
          path: videoPath,
          duration,
          size,
          bitrate,
          codec: videoStream?.codec_name || '',
          width: videoStream?.width || 0,
          height: videoStream?.height || 0,
          fps,
          totalFrames: parseInt(videoStream?.nb_frames || 0),
          hasAudio: !!audioStream,
          audioCodec: audioStream?.codec_name || '',
          audioChannels: audioStream?.channels || 0,
          audioBitrate,
          audioSampleRate: audioStream?.sample_rate || 0,
          format: info.format.format_name || ''
        };

        // Validate critical data
        if (result.size <= 0) {
          console.error('Essential video info missing:', {
            duration,
            size,
            format: info.format,
            streams: info.streams
          });
          reject('Essential video information not available');
          return;
        }
      } catch (e) {
        console.error('Parsing error:', e);
        reject('Error parsing ffprobe output');
        return;
      }

      // Fallback: recordings without duration metadata (OBS streams,
      // interrupted captures) get their real duration scanned from the
      // video packets. The scan also yields the frame count these files
      // do not report.
      if (!(result.duration > 0)) {
        const scanned = await measureDurationByPacketScan(ffprobePath, videoPath);
        if (scanned) {
          result.duration = scanned.duration;
          if (!(result.totalFrames > 0)) result.totalFrames = scanned.frames;
        }
      }

      // The bitrate depends on the duration: recompute it when the container
      // did not report one (or only reported it thanks to the fallback).
      if (!(result.bitrate > 0) && result.duration > 0 && result.size > 0) {
        result.bitrate = Math.round((result.size * 8) / result.duration);
      }

      // When the audio stream does not report a bitrate, measure it by
      // counting the bytes of its packets over a sample window.
      if (result.hasAudio && result.audioBitrate === 0) {
        const measured = await measureAudioBitrateBps(ffprobePath, videoPath, result.duration);
        if (measured > 0) {
          console.log(`[FFprobe] Audio bitrate measured from packets: ${Math.round(measured / 1000)} kbps`);
          result.audioBitrate = measured;
        }
      }

      resolve(result);
    });
  });
}

export { getVideoInfo };