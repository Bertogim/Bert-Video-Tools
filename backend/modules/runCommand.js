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

import SimpleStorage from './storage.js';
const storage = new SimpleStorage('video-tools-config.json');


function stripQuotesFromArgs(args) {
  return args.map(arg => {
    if (typeof arg === 'string') {
      return arg.replace(/"/g, '');
    }
    return arg;
  });
}

// Ensure the output folder exists
function ensurePathExists(dirPath) {
  // 1. Validate input
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw new Error('Path must be a non-empty string');
  }

  // 2. Normalize the path (optional, but recommended)
  const normalizedPath = path.normalize(dirPath);

  try {
    // 3. Create the folder when missing (recursive: true covers subfolders)
    if (!fs.existsSync(normalizedPath)) {
      fs.mkdirSync(normalizedPath, { recursive: true });
      console.log(`✔ Carpeta creada: ${normalizedPath}`);
    }
    return normalizedPath; // Returns the normalized path
  } catch (error) {
    console.error(`✖ Error al crear la carpeta "${normalizedPath}":`, error.message);
    throw error; // Re-throw for external handling
  }
}

// Extend sendMessageToFrontend to support ping/pong
import { broadcast } from '../events.js';
function sendMessageToFrontend(action, message) {
  broadcast(action, message);
}

function parseArgsStringToArgv(commandString) {
  const regex = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  return commandString.match(regex) || [];
}

// Extract paths from an ffmpeg command (improved for Windows)
function extractPathsFromArgs(args) {
  const inputPaths = [];
  let outputPath = null;

  // Helper: extract content between double quotes, when present.
  const unquote = (s) => {
    const m = s.match(/^"(.*)"$/);
    return m ? m[1] : s;
  };

  // First, collect the inputs: each '-i' followed by a quoted argument.
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-i' && i + 1 < args.length) {
      const candidate = args[i + 1];
      const quotedMatch = candidate.match(/^"(.*)"$/);
      if (quotedMatch) {
        inputPaths.push(unquote(candidate));
        i++; // skip the next one, already consumed as an input
      }
    }
  }

  // Then, collect every quoted path in order.
  const allQuoted = [];
  for (const arg of args) {
    const m = arg.match(/^"(.*)"$/);
    if (m) allQuoted.push(m[1]);
  }

  // Among the quoted paths, the output is the last one not present in inputPaths
  for (let i = allQuoted.length - 1; i >= 0; i--) {
    const candidate = allQuoted[i];
    // If it also appears as an input (e.g. same path for input and output), 
    // prefer one that was not already collected as an input at that position.
    if (!inputPaths.includes(candidate) || inputPaths.indexOf(candidate) !== i) {
      outputPath = candidate;
      break;
    }
  }

  // Fallback: when no distinct one is found, take the last quoted path
  if (!outputPath && allQuoted.length) {
    outputPath = allQuoted[allQuoted.length - 1];
  }

  return { inputPaths, outputPath };
}



/**
 * Returns the next output folder number and increments it.
 * Previously it returned `undefined`, which broke callers using it as a counter.
 */
function newFolderNum() {
  const current = Number(storage.get('OutputFolderNum'));
  const safe = Number.isFinite(current) ? current : 0;
  storage.set('OutputFolderNum', safe + 1);
  return safe;
}


// runFFmpeg with full logs and progress
async function runCommandWithProgress(commandType, args, onProgress = () => { }) {
  const isWindows = process.platform === 'win32';

  // Use ffmpeg.exe on Windows, ffmpeg on Linux/macOS, always from binariesPath
  const ffmpegPath = path.join(
    binariesPath,
    isWindows ? commandType + '.exe' : commandType
  );

  try {
    // Insert progress flags when missing: use -progress pipe:1 and disable excessive buffering
    // FFmpeg writes progress to stdout when -progress pipe:1 is used
    // To avoid breaking commands that already pass -progress, check first
    if (!args.includes('-progress')) {
      args.push('-progress', 'pipe:1');
    }

    // 4. Run FFmpeg with normalized paths
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

      let fullLog = '';
      let progressBuffer = '';

      // FFmpeg writes most logs to stderr; structured progress goes to stdout via -progress pipe:1
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        fullLog += text;
        // Optional: raw messages can also be exposed to the callback
        onProgress({ type: 'log', raw: text });
      });

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        fullLog += text; // progress is included here too
        progressBuffer += text;

        // FFmpeg sends blocks like:
        // key=value\n
        // ...
        // progress=continue\n
        // ...
        // progress=end\n
        // Process complete blocks
        const parts = progressBuffer.split(/\r?\n/);
        // When it does not end with an empty line, the last block is incomplete: keep buffering
        if (progressBuffer.endsWith('\n') || progressBuffer.endsWith('\r')) {
          progressBuffer = '';
        } else {
          progressBuffer = parts.pop() || '';
        }

        // Parse each block using "progress=" as the delimiter
        let current = {};
        parts.forEach((line) => {
          if (!line) return;
          const [key, value] = line.split('=');
          if (key) {
            current[key.trim()] = value !== undefined ? value.trim() : '';
          }
        });
        onProgress({ type: 'progress', data: current });

      });

      child.on('error', (err) => {
        reject({
          success: false,
          error: err.message,
          command: `${ffmpegPath} ${args.join(' ')}`
        });
      });

      child.on('close', (code, signal) => {
        const success = code === 0;
        if (success) {
          // final progress
          //onProgress({ type: 'progress', data: { progress: 'end' } });
          console.log('[run' + commandType + ']', 'Terminado');
          resolve({
            success: true
          });
        } else {
          reject({
            success: false,
            error: commandType + ` exited with code ${code}${signal ? ` signal ${signal}` : ''}`,
            command: `${ffmpegPath} ${args.join(' ')}`,
            output: fullLog
          });
        }
      });
    });
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function detectMediaCommand(commandString) {
  if (!commandString) return null;

  const normalizedCommand = commandString.trim().toLowerCase();

  if (normalizedCommand.startsWith('ffmpeg')) {
    return 'ffmpeg';
  } else if (normalizedCommand.startsWith('mkvmerge')) {
    return 'mkvmerge';
  }
}
function removeCommandPrefix(commandString) {
  return commandString.replace(/^(ffmpeg|mkvmerge)\s+/i, '');
}

async function runCommand(folderID, command) {
  try {
    // 1. Clean up and parse the command
    const commandType = detectMediaCommand(command);

    const cleanedCommand = removeCommandPrefix(command);
    let args = parseArgsStringToArgv(cleanedCommand);

    // 2. Verify and normalize paths
    const { inputPaths, outputPath } = extractPathsFromArgs(args);

    // First strip the quotes from the args so they can be substituted correctly
    args = stripQuotesFromArgs(args);

    // Normalize paths for the current platform: convert Windows backslashes to the platform separator
    const normalizePathForPlatform = (p) => {
      if (!p) return p;
      return path.normalize(p.replace(/\\/g, path.sep));
    };

    const normalizedInputPaths = inputPaths.map(normalizePathForPlatform);
    const normalizedOutputPath = normalizePathForPlatform(outputPath);

    // Replace every detected path in the args with its normalized version
    const pathMap = new Map();
    inputPaths.forEach((orig, i) => pathMap.set(orig, normalizedInputPaths[i]));
    if (outputPath) pathMap.set(outputPath, normalizedOutputPath);

    args = args.map(a => (pathMap.get(a) ? pathMap.get(a) : a));

    // Make sure the output folder exists (when an output was detected)
    if (normalizedOutputPath) {
      await ensurePathExists(path.dirname(normalizedOutputPath));
    }

    // 3. Run FFmpeg with normalized paths
    await runCommandWithProgress(commandType, args, (event) => {
      if (event.type === 'log') {
        console.log('[' + commandType + ' log]', event.raw);
      } else if (event.type === 'progress') {
        //console.log('[progress update]', event.data);
        // event.data may include: frame, fps, bitrate, total_size, out_time_ms, progress, etc.
        sendMessageToFrontend(commandType + '-progress', { folderID, info: event.data })
      }
    })

    return normalizedOutputPath || outputPath

    /*
    return new Promise((resolve, reject) => {
      execFile(
        ffmpegPath,
        args,
        {
          maxBuffer: 1024 * 1024 * 10
        },
        (error, stdout, stderr) => {
          if (error) {
            console.error('[FFmpeg error]', error, stdout, stderr);
            reject({
              success: false,
              error: stderr || error.message,
              command: `${ffmpegPath} ${args.join(' ')}`
            });
          } else {
            resolve({
              success: true,
              output: stdout || stderr
            });
          }
        }
      );
    });
    */
  } catch (error) {
    // runCommandWithProgress rejects with a plain object, not an Error, so
    // error.message alone would be undefined and the frontend would only show
    // a generic "FFmpeg failed" with no clue about the real cause.
    return {
      success: false,
      error: error.error || error.message || String(error),
      output: error.output,
      command: error.command
    };
  }
}



export { runCommand, runCommandWithProgress, newFolderNum };