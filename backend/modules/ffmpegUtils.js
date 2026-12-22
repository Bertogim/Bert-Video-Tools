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

      try {
        const info = JSON.parse(stdout);
        const videoStream = info.streams.find(s => s.codec_type === 'video');
        const audioStream = info.streams.find(s => s.codec_type === 'audio');

        // Manejar diferentes formatos de duración
        let duration = 0;
        if (info.format.duration) {
          duration = parseFloat(info.format.duration);
        } else if (videoStream?.duration) {
          duration = parseFloat(videoStream.duration);
        } else if (videoStream?.tags?.DURATION) {
          // Manejar formato HH:MM:SS.mmm
          const timeParts = videoStream.tags.DURATION.split(':');
          if (timeParts.length === 3) {
            duration = parseFloat(timeParts[0]) * 3600 +
              parseFloat(timeParts[1]) * 60 +
              parseFloat(timeParts[2]);
          }
        }

        // Manejar tamaño del archivo
        let size = 0;
        if (info.format.size) {
          size = parseInt(info.format.size);
        } else if (info.format.tags && info.format.tags.FILESIZE) {
          size = parseInt(info.format.tags.FILESIZE);
        }

        // Calcular bitrate si no está disponible
        let bitrate = 0;
        if (info.format.bit_rate) {
          bitrate = parseInt(info.format.bit_rate);
        } else if (size > 0 && duration > 0) {
          bitrate = Math.round((size * 8) / duration);
        }

        // Obtener FPS de manera más robusta
        let fps = 0;
        if (videoStream?.r_frame_rate) {
          try {
            const [num, den] = videoStream.r_frame_rate.split('/');
            fps = den ? parseInt(num) / parseInt(den) : parseFloat(num);
          } catch (e) {
            fps = parseFloat(videoStream.r_frame_rate) || 0;
          }
        }

        const result = {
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
          audioBitrate: parseInt(audioStream?.bit_rate || 0),
          audioSampleRate: audioStream?.sample_rate || 0,
          format: info.format.format_name || ''
        };

        // Validación de datos críticos
        if (size <= 0) {
          console.error('Essential video info missing:', {
            duration,
            size,
            format: info.format,
            streams: info.streams
          });
          reject('Información esencial del video no disponible');
          return;
        }

        resolve(result);
      } catch (e) {
        console.error('Parsing error:', e);
        reject('Error parsing ffprobe output');
      }
    });
  });
}

export { getVideoInfo };