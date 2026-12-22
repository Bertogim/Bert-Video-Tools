import http from 'http';
import { spawn } from 'child_process';
import path from 'path';
import { BIN_DIR } from './variables.js';
import { getVideoInfo } from './ffmpegUtils.js';

// Map to track active sessions: streamId -> { videoPath, videoInfo, activeProcesses }
const sessions = new Map();
let serverPort = 3000;
let serverInstance = null;
// Cap for the free-port search: prevents an endless scan.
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

    // The player handles one video at a time: when a new one is registered,
    // previous sessions no longer have a consumer. Before this change their
    // processes died on the next request; now a live ffmpeg can stay frozen
    // indefinitely (RAM/VRAM retention), so it is released right here.
    for (const [oldId, oldSession] of sessions) {
      if (oldId === streamId) continue;
      if (oldSession.live) {
        try { oldSession.live.proc.kill('SIGKILL'); } catch (_) { }
        oldSession.live = null;
      }
      for (const stale of Array.from(oldSession.activeProcesses)) {
        try { stale.kill('SIGKILL'); } catch (_) { }
      }
      oldSession.activeProcesses.clear();
      oldSession.currentProcess = null;
      sessions.delete(oldId);
      console.log(`[StreamServer] Released stale session ${oldId}`);
    }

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
      // Initial burst: the first seconds of input are read without honoring
      // the readrate so the first chunk arrives immediately. The 1x pace kicks
      // in after the burst (steady state untouched).
      '-readrate_initial_burst', '5',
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

  session.requestVersion += 1;

  // Cap on the cache of bytes already produced by the live ffmpeg: if a
  // reconnect arrives after the cache overflowed, the only option left is
  // to relaunch ffmpeg from the requested point.
  const MAX_CACHE_BYTES = 96 * 1024 * 1024;

  // Reuse the live ffmpeg when the SAME start point is requested again.
  // Browsers open a probing connection, read the headers, close it and
  // reconnect; with -readrate 1 (production at 1x pace) every relaunch paid
  // the full TTFB again, and the sum of reconnections was the initial
  // loading latency.
  let live = session.live;
  const canReuse = !!(
    live &&
    live.startSec === startSec &&
    !live.overflowed &&
    live.proc &&
    live.proc.exitCode === null &&
    live.proc.signalCode === null
  );

  if (!canReuse) {
    // Different point (seek) or dead process: drop the previous ffmpeg and its viewers.
    if (live) {
      for (const v of Array.from(live.viewers)) {
        try { if (!v.writableEnded) v.end(); } catch (_) { }
      }
      try { live.proc.kill('SIGKILL'); } catch (_) { }
      session.live = null;
      live = null;
    }
    for (const stale of Array.from(session.activeProcesses)) {
      try { stale.kill('SIGKILL'); } catch (_) { }
    }
    session.activeProcesses.clear();
    session.currentProcess = null;
  }

  console.log(`[StreamServer] Stream request for session ${streamId} at ${startSec}s (${canReuse ? 'reutilizando el ffmpeg vivo' : 'nuevo ffmpeg'})`);

  let bufferedChunks = [];

  if (!canReuse) {
    // Encoders to attempt in order of priority (GPU -> CPU fallback)
    const encoderCandidates = ['h264_nvenc', 'h264_amf', 'libx264'];
    let activeChild = null;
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

    // Session cache: every byte produced by this ffmpeg for this start
    // point. When reconnecting to the same point they are replayed and the
    // viewer latches onto the live process, with no relaunch.
    const proc = activeChild;
    live = session.live = {
      startSec,
      proc,
      chunks: bufferedChunks.slice(),
      bytes: bufferedChunks.reduce((n, c) => n + c.length, 0),
      viewers: new Set(),
      backedUp: new Set(),
      paused: false,
      overflowed: false
    };

    // 'data' is registered ONCE per process: each chunk goes to the cache
    // and to every attached viewer (several can exist with reuse).
    proc.stdout.on('data', (chunk) => {
      const l = session.live;
      if (!l || l.proc !== proc) return;
      if (!l.overflowed) {
        l.chunks.push(chunk);
        l.bytes += chunk.length;
        if (l.bytes > MAX_CACHE_BYTES) {
          l.overflowed = true;
          l.chunks = null; // free memory; the next reconnect will require a respawn
        }
      }
      if (l.viewers.size === 0) {
        // Nobody connected: freeze production (saves CPU/RAM); on reconnect
        // the cache is replayed and streaming resumes from that point.
        if (!l.paused) { l.paused = true; proc.stdout.pause(); }
        return;
      }
      if (l.backedUp.size >= l.viewers.size) {
        // All viewers stalled: let the pipe buffer act as the cushion.
        if (!l.paused) { l.paused = true; proc.stdout.pause(); }
        return;
      }
      if (l.paused) { l.paused = false; proc.stdout.resume(); }
      for (const v of Array.from(l.viewers)) {
        if (v.writableEnded || v.destroyed) { l.viewers.delete(v); l.backedUp.delete(v); continue; }
        const writeOk = v.write(chunk);
        if (!writeOk) l.backedUp.add(v);
      }
    });

    // When the process dies, cleanly close every attached viewer.
    proc.on('exit', (code) => {
      const l = session.live;
      console.log(`[StreamServer] FFmpeg process exited with code ${code} for session ${streamId}`);
      if (l && l.proc === proc) {
        for (const v of Array.from(l.viewers)) {
          try { if (!v.writableEnded) v.end(); } catch (_) { }
        }
        l.viewers.clear();
        session.live = null;
      }
      session.activeProcesses.delete(proc);
      if (session.currentProcess === proc) session.currentProcess = null;
    });
  }

  // Response is ALWAYS 200 chunked, without Accept-Ranges or Content-Range:
  // browsers treat it as a live stream and do not reconnect by byte offset
  // (seeking is done client-side with &start=<sec>, which is another URL).
  // Advertising fake ranges (0-999999999999/1000000000000) caused the
  // browser to reconnect requesting huge offsets and the server to restart
  // ffmpeg on every attempt: that loop was the startup latency.
  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Connection': 'keep-alive',
    'Transfer-Encoding': 'chunked'
  });

  // Attach the viewer BEFORE replaying the cache: the replay is synchronous
  // and cannot interleave with 'data' events (Node is single-threaded), so
  // no chunk is lost between the replay and the live feed.
  live.viewers.add(res);
  if (live.chunks) {
    for (const chunk of live.chunks) {
      if (res.writableEnded || res.destroyed) break;
      const writeOk = res.write(chunk);
      if (!writeOk) live.backedUp.add(res);
    }
  }

  // Resume production once there is a viewer (it may be frozen if the
  // ffmpeg was left with nobody connected).
  if (live.paused && live.viewers.size > 0) {
    live.paused = false;
    try { live.proc.stdout.resume(); } catch (_) { }
  }

  // Per-viewer backpressure: process reading is only paused when ALL
  // viewers are stalled; it resumes as soon as one drains.
  res.on('drain', () => {
    const l = session.live;
    if (!l || l.proc !== live.proc) return;
    l.backedUp.delete(res);
    if (l.paused && l.backedUp.size < l.viewers.size) {
      l.paused = false;
      try { live.proc.stdout.resume(); } catch (_) { }
    }
  });

  // On connection close the viewer is ONLY detached: the ffmpeg stays
  // alive (frozen when nobody remains) for reuse on the next reconnect.
  const removeViewer = () => {
    const l = session.live;
    if (!l || l.proc !== live.proc) return;
    l.viewers.delete(res);
    l.backedUp.delete(res);
    if (l.viewers.size === 0 && !l.paused) {
      l.paused = true;
      try { live.proc.stdout.pause(); } catch (_) { }
    }
  };
  req.on('close', removeViewer);
  res.on('close', removeViewer);
  res.on('error', removeViewer);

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

  // Without the cap the recursion kept climbing ports without limit when
  // many were busy, hanging the backend startup indefinitely.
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
