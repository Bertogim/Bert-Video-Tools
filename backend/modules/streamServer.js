import http from 'http';
import { spawn } from 'child_process';
import path from 'path';
import { BIN_DIR } from './variables.js';
import { getVideoInfo } from './ffmpegUtils.js';

// Map to track active sessions: streamId -> { videoPath, videoInfo, activeProcesses }
const sessions = new Map();
let serverPort = 3000;
let serverInstance = null;
// Tope para la busqueda de puerto libre: evita un escaneo infinito.
const MAX_STREAM_PORT = 3200;

/**
 * Generates a unique stream identifier.
 */
function generateId() {
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
}

/**
 * Probes a video file and registers it as a stream session.
 * @param {string} videoPath - Absolute path of the video file
 * @returns {Promise<{ streamId: string, url: string }>}
 */
export async function registerStream(videoPath) {
  try {
    console.log(`[StreamServer] Probing video info for: ${videoPath}`);
    const videoInfo = await getVideoInfo(videoPath);
    const streamId = generateId();

    sessions.set(streamId, {
      videoPath,
      videoInfo,
      activeProcesses: new Set(),
      currentProcess: null,
      requestVersion: 0
    });

    console.log(`[StreamServer] Registered stream: ${streamId} for ${videoPath}`);
    return {
      streamId,
      url: `http://localhost:${serverPort}/stream?id=${streamId}`,
      videoInfo
    };
  } catch (err) {
    console.error(`[StreamServer] Error registering stream:`, err);
    throw err;
  }
}

/**
 * Suspends (SIGSTOP) all active transcoding processes for a stream ID.
 * Only works on Unix-based systems.
 * @param {string} streamId
 */
export function pauseStream(streamId) {
  const session = sessions.get(streamId);
  if (!session) return false;

  console.log(`[StreamServer] Manually pausing stream: ${streamId}`);
  let success = false;
  if (process.platform !== 'win32') {
    const children = Array.from(new Set([session.currentProcess, ...session.activeProcesses].filter(Boolean)));
    for (const child of children) {
      try {
        child.kill('SIGSTOP');
        child.isSuspended = true;
        success = true;
      } catch (err) {
        console.error(`[StreamServer] Error sending SIGSTOP to process:`, err);
      }
    }
  } else {
    console.warn(`[StreamServer] Manual pause (SIGSTOP) not supported on Windows. Relying on TCP backpressure.`);
  }
  return success;
}

/**
 * Resumes (SIGCONT) all active transcoding processes for a stream ID.
 * Only works on Unix-based systems.
 * @param {string} streamId
 */
export function resumeStream(streamId) {
  const session = sessions.get(streamId);
  if (!session) return false;

  console.log(`[StreamServer] Manually resuming stream: ${streamId}`);
  let success = false;
  if (process.platform !== 'win32') {
    const children = Array.from(new Set([session.currentProcess, ...session.activeProcesses].filter(Boolean)));
    for (const child of children) {
      try {
        child.kill('SIGCONT');
        child.isSuspended = false;
        success = true;
      } catch (err) {
        console.error(`[StreamServer] Error sending SIGCONT to process:`, err);
      }
    }
  }
  return success;
}

/**
 * Spawns an FFmpeg child process with a specific encoder candidate.
 * Collects early chunks and verifies stability to filter out early GPU crashes.
 */
function trySpawnEncoder(encoderName, videoPath, startSec, hasAudio) {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    const ffmpegPath = path.join(BIN_DIR, isWindows ? 'ffmpeg.exe' : 'ffmpeg');

    // Basic arguments for reading and hardware decoding
    const args = [
      //'-re', 
      '-readrate', '1', // Force reading at native framerate (1x)
      '-readrate_catchup', '1000',
      '-hwaccel', 'auto', // Attempt automatic hardware decoding
    ];

    if (startSec > 0) {
      args.push('-ss', startSec.toString());
    }

    args.push('-i', videoPath);

    // Video transcode setup (mandatory recode)
    args.push('-c:v', encoderName, '-pix_fmt', 'yuv420p', '-g', '30', '-threads', '4');

    // Quality tuning per encoder
    if (encoderName === 'libx264') {
      args.push('-preset', 'ultrafast', '-crf', '20', '-tune', 'zerolatency');
    } else if (encoderName === 'h264_nvenc') {
      args.push('-preset', 'p1', '-tune', 'ull', '-cq', '20', '-b:v', '0', '-maxrate', '0', '-bufsize', '0');
    } else if (encoderName === 'h264_amf') {
      args.push('-usage', 'lowlatency', '-b:v', '0', '-maxrate', '0', '-bufsize', '0');
    } else {
      args.push('-preset', 'ultrafast', '-crf', '20', '-tune', 'zerolatency');
    }

    // Audio setup (high-fidelity AAC or omit if no audio)
    if (hasAudio) {
      args.push('-c:a', 'aac', '-b:a', '320k');
    } else {
      args.push('-an');
    }

    // Output format and fragmented MP4 stream parameters
    args.push(
      '-avoid_negative_ts', 'make_zero',
      '-f', 'mp4',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
      '-max_interleave_delta', '0'
    );

    // Stream to stdout
    args.push('pipe:1');

    console.log(`[StreamServer] Spawning FFmpeg (${encoderName}): ${ffmpegPath} ${args.join(' ')}`);

    const child = spawn(ffmpegPath, args);
    const stdoutChunks = [];
    let isResolved = false;
    let isExited = false;
    let exitCode = null;
    let stderrLog = '';

    child.stderr.on('data', (data) => {
      stderrLog += data.toString();
      //console.log(`[FFmpeg][${encoderName}] ${data.toString().trim()}`);
    });

    const onData = (chunk) => {
      stdoutChunks.push(chunk);
      if (!isResolved) {
        // Wait 250ms to ensure the encoder initializes and doesn't crash shortly after
        setTimeout(() => {
          if (!isResolved) {
            if (isExited) {
              isResolved = true;
              child.stdout.off('data', onData);
              reject(new Error(`FFmpeg exited with code ${exitCode} shortly after writing headers. Stderr: ${stderrLog}`));
            } else {
              isResolved = true;
              resolve({
                child,
                stdoutChunks,
                removeListener: () => child.stdout.off('data', onData)
              });
            }
          }
        }, 250);
      }
    };

    child.stdout.on('data', onData);

    child.on('error', (err) => {
      if (!isResolved) {
        isResolved = true;
        child.stdout.off('data', onData);
        reject(new Error(`Failed to spawn process: ${err.message}`));
      }
    });

    child.on('exit', (code) => {
      isExited = true;
      exitCode = code;
      if (!isResolved) {
        isResolved = true;
        child.stdout.off('data', onData);
        reject(new Error(`FFmpeg exited with code ${code} before writing headers. Stderr: ${stderrLog}`));
      }
    });
  });
}

/**
 * Handles incoming HTTP stream requests.
 */
async function handleRequest(req, res) {
  try {
  // Add CORS headers for webview compatibility
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://localhost:${serverPort}`);

  if (parsedUrl.pathname !== '/stream') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return;
  }

  const streamId = parsedUrl.searchParams.get('id');
  const startParam = parsedUrl.searchParams.get('start') || '0';
  const startSec = parseFloat(startParam) || 0;

  const session = sessions.get(streamId);
  if (!session) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Stream session not found');
    return;
  }

  const { videoPath, videoInfo } = session;
  const hasAudio = videoInfo.hasAudio;

  // Kill ALL previous FFmpeg processes for this session before starting a new one.
  // This prevents zombie processes accumulating on every seek.
  for (const stale of Array.from(session.activeProcesses)) {
    try { stale.kill('SIGKILL'); } catch (_) { }
  }
  session.activeProcesses.clear();
  session.currentProcess = null;
  session.requestVersion += 1;

  console.log(`[StreamServer] Starting stream client request for session ${streamId} starting at ${startSec}s`);

  // Encoders to attempt in order of priority (GPU -> CPU fallback)
  const encoderCandidates = ['h264_nvenc', 'h264_amf', 'libx264'];
  let activeChild = null;
  let bufferedChunks = [];
  let removeListenerFn = null;

  for (const encoder of encoderCandidates) {
    try {
      const result = await trySpawnEncoder(encoder, videoPath, startSec, hasAudio);
      activeChild = result.child;
      bufferedChunks = result.stdoutChunks;
      removeListenerFn = result.removeListener;
      console.log(`[StreamServer] Successfully verified and started streaming using encoder: ${encoder}`);
      break;
    } catch (err) {
      console.warn(`[StreamServer] Encoder ${encoder} failed verification: ${err.message}. Trying next candidate...`);
    }
  }

  if (!activeChild) {
    console.error(`[StreamServer] All encoders failed to stream video path: ${videoPath}`);
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Failed to initialize transcoding stream');
    return;
  }

  // Remove the temporary spawning listener synchronously to avoid double-processing chunks
  if (removeListenerFn) removeListenerFn();

  // Add child to the session's set of active processes
  session.activeProcesses.add(activeChild);
  session.currentProcess = activeChild;
  activeChild.isSuspended = false;

  // Handle Range headers for WebKit compatibility (Tauri)
  const rangeHeader = req.headers.range;
  let statusCode = 200;
  const headers = {
    'Content-Type': 'video/mp4',
    'Connection': 'keep-alive',
    'Transfer-Encoding': 'chunked',
    'Accept-Ranges': 'bytes'
  };

  if (rangeHeader) {
    statusCode = 206;
    const parts = rangeHeader.replace(/bytes=/, "").split("-");
    const startByte = parseInt(parts[0], 10) || 0;
    headers['Content-Range'] = `bytes ${startByte}-999999999999/1000000000000`;
    console.log(`[StreamServer] Responding with 206 Partial Content for Range: ${rangeHeader}`);
  }

  // Send chunked HTTP response headers for fragmented MP4
  res.writeHead(statusCode, headers);

  // Write all collected chunks synchronously
  for (const chunk of bufferedChunks) {
    res.write(chunk);
  }

  // Backpressure: pause/resume the Node.js readable stream only.
  // SIGSTOP/SIGCONT caused noisy oscillation logs and burst behaviour.
  // Ojo: cleanup() puede poner activeChild = null mientras quedan eventos
  // 'data' en cola -> usar el proceso capturado en local, nunca activeChild.
  const proc = activeChild;
  proc.stdout.on('data', (chunk) => {
    if (activeChild !== proc) return; // ya se hizo cleanup
    const writeOk = res.write(chunk);
    if (!writeOk && proc.stdout) {
      proc.stdout.pause();
    }
  });

  res.on('drain', () => {
    if (activeChild === proc && proc.stdout) proc.stdout.resume();
  });

  // End HTTP response cleanly if FFmpeg process exits
  const onProcessExit = (code) => {
    if (session.currentProcess === proc) {
      session.currentProcess = null;
    }
    session.activeProcesses.delete(proc);
    console.log(`[StreamServer] FFmpeg process exited with code ${code} for stream ${streamId}`);
    res.end();
  };
  proc.on('exit', onProcessExit);

  // Cleanup handler for connection close or error
  const cleanup = () => {
    if (activeChild === proc) {
      activeChild = null;
    }
    proc.off('exit', onProcessExit);
    proc.stdout.removeAllListeners('data');
    if (session.currentProcess === proc) {
      session.currentProcess = null;
    }
    session.activeProcesses.delete(proc);
    console.log(`[StreamServer] Stream connection closed. Cleaning up FFmpeg process.`);
    try {
      proc.kill('SIGKILL');
    } catch (e) {
      // ignore
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);

  } catch (e) {
    console.error("[StreamServer] handleRequest error:", e);
    try {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Stream error: " + (e && e.message ? e.message : String(e)));
    } catch (_) {}
  }
}

/**
 * Starts the HTTP streaming server on the first available port.
 * @param {number} startPort - The port to start trying from
 * @returns {Promise<number>} - Resolves with the port the server is listening on
 */
export function startStreamServer(startPort = 3000) {
  if (serverInstance) {
    return Promise.resolve(serverPort);
  }

  // Sin tope la recursion iba subiendo puertos sin limite si habia muchos
  // ocupados, colgando el arranque del backend indefinidamente.
  if (startPort > MAX_STREAM_PORT) {
    return Promise.reject(
      new Error(`No se encontro un puerto libre entre el ${startPort - (MAX_STREAM_PORT - 3000)} y el ${MAX_STREAM_PORT}`)
    );
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer(handleRequest);

    server.listen(startPort, () => {
      serverPort = startPort;
      serverInstance = server;
      console.log(`[StreamServer] HTTP Streaming Server successfully running on http://localhost:${serverPort}`);
      resolve(serverPort);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.warn(`[StreamServer] Port ${startPort} is in use. Trying port ${startPort + 1}...`);
        server.close();
        resolve(startStreamServer(startPort + 1));
      } else {
        console.error(`[StreamServer] Server failed to start:`, err);
        reject(err);
      }
    });
  });
}
