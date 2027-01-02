#!/usr/bin/env node
/**
 * Stream server smoke test (pure HTTP client, no new dependencies).
 *
 * Exercises the same connection pattern a real browser produces against the
 * streaming server (backend/modules/streamServer.js):
 *
 *   1. Register a stream session through the backend API.
 *   2. Probe connection: open, read a little, abort (browsers do this).
 *   3. Playback connection: must keep flowing with no long stalls.
 *   4. pauseStream / resumeStream (SIGSTOP/SIGCONT) must actually stop and
 *      restart the byte flow.
 *   5. Seek (&start=<sec>) must spawn a fresh producer that delivers data.
 *
 * Usage:
 *   node tests/stream-smoke.mjs [--api-port 25000] [--spawn]
 *
 * Port discovery: --api-port flag, then BVT_API_PORT env, then the port the
 * app persists in standalone-port.json, then 25000.
 * With --spawn the test launches `node server.js --no-tray --no-browser`
 * itself (only use this when no other instance is running: it rewrites the
 * saved port file).
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// ── App data dir (mirrors backend/modules/variables.js) ─────────────────
const APP_NAME = 'bertogim-video-tools';
function appDataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA, APP_NAME, 'Video');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME, 'Video');
  return path.join(home, '.local', 'share', APP_NAME, 'Video');
}

// ── Tiny check harness ───────────────────────────────────────────────────
let passed = 0, failed = 0;
function check(name, ok, detail = '') {
  const tag = ok ? 'OK  ' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
  ok ? passed++ : failed++;
}

// ── CLI args ─────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : null;
}
const SPAWN = argv.includes('--spawn');

// ── API port discovery ───────────────────────────────────────────────────
let apiPort = Number(argValue('--api-port') || process.env.BVT_API_PORT) || null;
if (!apiPort) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(appDataDir(), 'standalone-port.json'), 'utf8'));
    if (Number.isInteger(saved.port)) apiPort = saved.port;
  } catch (_) { /* no saved port */ }
}
if (!apiPort) apiPort = 25000;

// ── Helpers ──────────────────────────────────────────────────────────────
async function apiCmd(name, args = {}) {
  const r = await fetch(`http://localhost:${apiPort}/api/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd: name, args })
  });
  const body = await r.json();
  return body.data !== undefined ? body.data : body;
}

async function waitForApi(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const pong = await apiCmd('pong');
      if (pong && pong.success) return true;
    } catch (_) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

/**
 * Reads a stream URL while tracking gaps between chunks.
 * Returns stats; the caller decides what is acceptable.
 */
async function readStream(url, { durationMs, onTick } = {}) {
  const ctl = new AbortController();
  const killer = setTimeout(() => ctl.abort(), durationMs);
  const t0 = Date.now();
  let total = 0, maxGap = 0, lastData = Date.now(), endedByServer = false;
  try {
    const r = await fetch(url, { signal: ctl.signal });
    const reader = r.body.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) { endedByServer = true; break; }
      total += chunk.value.length;
      const now = Date.now();
      const gap = now - lastData;
      if (gap > maxGap) maxGap = gap;
      lastData = now;
      if (onTick) onTick({ elapsed: now - t0, total, maxGap });
    }
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  } finally {
    clearTimeout(killer);
  }
  return { total, maxGap, endedByServer, elapsed: Date.now() - t0 };
}

// ── Test clip generation ─────────────────────────────────────────────────
async function ensureTestClip() {
  const binDir = path.join(appDataDir(), 'tools');
  const ffmpeg = path.join(binDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (!fs.existsSync(ffmpeg)) throw new Error(`ffmpeg not found at ${ffmpeg} (launch the app once to download the tools)`);
  const clip = path.join(os.tmpdir(), 'bvt-stream-smoke-clip.mp4');
  // 30s 640x360 test pattern + tone, ~3 Mbps so byte-flow thresholds are sane.
  await new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30',
      '-c:v', 'libx264', '-b:v', '3M', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-shortest', clip
    ], { stdio: 'ignore' });
    p.on('exit', c => c === 0 ? resolve() : reject(new Error(`ffmpeg clip generation exited with ${c}`)));
    p.on('error', reject);
  });
  return clip;
}

// ── Main ─────────────────────────────────────────────────────────────────
let spawned = null;
try {
  if (SPAWN) {
    console.log(`Spawning server (no tray/browser)...`);
    spawned = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--no-tray', '--no-browser'], {
      cwd: ROOT, stdio: 'ignore', detached: false
    });
  }

  check('backend API reachable', await waitForApi(), `port ${apiPort}`);

  // The backend (and with it the stream server) starts lazily on the first
  // start_backend_once command: the browser page normally sends it, but a
  // headless run must bootstrap it explicitly.
  await apiCmd('start_backend_once');
  let streamPort = null;
  for (let i = 0; i < 50; i++) {
    const diag = await apiCmd('app_diagnostics');
    if (diag && diag.streamPort) { streamPort = diag.streamPort; break; }
    await new Promise(r => setTimeout(r, 200));
  }
  check('stream server started', !!streamPort, `port ${streamPort}`);

  const clip = await ensureTestClip();
  const reg = await apiCmd('getStreamId', { videoPath: clip });
  check('registerStream returns a session',
    !!(reg && reg.streamId && reg.url && reg.videoInfo && reg.videoInfo.duration > 0),
    `id=${reg && reg.streamId}`);

  const base = reg.url;

  // 1. Probe pattern: open + quick abort, then reconnect. The server must
  //    keep the producer alive and serve the reconnect without a stall.
  const probeCtl = new AbortController();
  // The abort is EXPECTED: a clean AbortError means the probe connection was
  // cancelled by the client, not that the server failed. Any other failure
  // (or a null) is what this check guards against.
  const probe = fetch(base, { signal: probeCtl.signal })
    .then(() => 'resolved')
    .catch(e => (e && e.name === 'AbortError') ? 'aborted' : null);
  await new Promise(r => setTimeout(r, 400));
  probeCtl.abort();
  check('probe connection survives abort', (await probe) !== null);

  // 2. Playback after reconnect: no stalls longer than 5s (the initial burst
  //    is 5s of content; anything longer means the producer died or froze).
  const play = await readStream(base, { durationMs: 10000 });
  check('playback flows after probe/reconnect', play.total > 500_000, `bytes=${play.total}`);
  check('playback has no long stall', play.maxGap < 5000, `maxGap=${play.maxGap}ms`);

  // 3. Manual pause (SIGSTOP) / resume (SIGCONT) on ONE persistent
  //    connection. A fresh connection would replay the session cache, so
  //    byte totals cannot be compared across connections: measure the flow
  //    inside a single live connection instead.
  {
    const ctl = new AbortController();
    const r = await fetch(base, { signal: ctl.signal });
    const reader = r.body.getReader();
    // A single in-flight read is reused across windows: a read() that is
    // still pending when its window expires (e.g. while the stream is
    // paused) must NOT be dropped, or its chunk would be lost.
    let pendingRead = null;
    const readOnce = () => {
      if (!pendingRead) {
        pendingRead = reader.read().finally(() => { pendingRead = null; });
      }
      return pendingRead;
    };
    const window = async (ms, label) => {
      const t0 = Date.now();
      let bytes = 0;
      while (Date.now() - t0 < ms) {
        const winner = await Promise.race([
          readOnce(),
          new Promise((res) => setTimeout(() => res({ tick: true }), 250))
        ]);
        if (winner.tick) continue;
        if (winner.done) { console.log(`  (${label}: server ended the stream)`); break; }
        bytes += winner.value.length;
      }
      return bytes;
    };
    await window(3000, 'warm-up'); // producer runs at realtime pace
    await apiCmd('pauseStream', { streamId: reg.streamId });
    const pausedFlow = await window(3000, 'paused');
    await apiCmd('resumeStream', { streamId: reg.streamId });
    const resumedFlow = await window(4000, 'resumed');
    ctl.abort();
    check('pauseStream stops the flow', pausedFlow < 300_000, `bytes while paused=${pausedFlow}`);
    check('resumeStream restarts the flow', resumedFlow > 300_000, `bytes after resume=${resumedFlow}`);
  }

  // 4. Seek: a &start=<sec> URL must deliver a fresh burst quickly.
  const seek = await readStream(`${base}&start=10`, { durationMs: 4000 });
  check('seek delivers a fresh burst', seek.total > 300_000, `bytes=${seek.total}`);

} catch (err) {
  check('unexpected error', false, `${err && err.name}: ${err && err.message} cause=${err && err.cause ? (err.cause.code || err.cause.message) : '-'}`);
} finally {
  if (spawned) {
    try { spawned.kill('SIGTERM'); } catch (_) { }
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
