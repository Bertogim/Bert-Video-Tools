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

    const probe = spawn(ffprobePath, args);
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

    const ffprobe = spawn(ffprobePath, args);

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

    ffprobe.on('close', (code) => {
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

        // Handle different duration formats
        let duration = 0;
        if (info.format.duration) {
          duration = parseFloat(info.format.duration);
        } else if (videoStream?.duration) {
          duration = parseFloat(videoStream.duration);
        } else if (videoStream?.tags?.DURATION) {
          // Handle HH:MM:SS.mmm format
          const timeParts = videoStream.tags.DURATION.split(':');
          if (timeParts.length === 3) {
            duration = parseFloat(timeParts[0]) * 3600 +
              parseFloat(timeParts[1]) * 60 +
              parseFloat(timeParts[2]);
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
        if (size <= 0) {
          console.error('Essential video info missing:', {
            duration,
            size,
            format: info.format,
            streams: info.streams
          });
          reject('Essential video information not available');
          return;
        }

        // When the audio bitrate is missing it is measured from the packet
        // bytes (see below); only resolve immediately otherwise.
        if (!(result.hasAudio && result.audioBitrate === 0)) {
          resolve(result);
        }
      } catch (e) {
        console.error('Parsing error:', e);
        reject('Error parsing ffprobe output');
        return;
      }

      // When the audio stream does not report a bitrate, measure it by
      // counting the bytes of its packets over a sample window (kept
      // outside the try block so it cannot reject the main probe).
      if (result && result.hasAudio && result.audioBitrate === 0) {
        measureAudioBitrateBps(ffprobePath, videoPath, result.duration)
          .then((measured) => {
            if (measured > 0) {
              console.log(`[FFprobe] Audio bitrate measured from packets: ${Math.round(measured / 1000)} kbps`);
              result.audioBitrate = measured;
            }
            resolve(result);
          })
          .catch(() => resolve(result));
        return;
      }

      resolve(result);
    });
  });
}

export { getVideoInfo };