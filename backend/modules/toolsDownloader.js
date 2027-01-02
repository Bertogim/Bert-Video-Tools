// Download of the external tools (ffmpeg/ffprobe/yt-dlp/mkvmerge).
//
// In the Tauri version this lived on the Rust side; in the standalone version
// the Node backend does it: it checks what is missing in BIN_DIR, downloads
// it from the URLs in variables.js, extracts it and leaves the binaries ready
// next to the rest of the modules (they all spawn from binariesPath).
//
// Progress goes to the browser as 'download-progress' SSE events, exactly the
// shape downloading.html already consumed in the Tauri version:
//   { label: 'ffmpeg / ffprobe', percentage: 42 }

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';

import { binaries, BIN_DIR, TMP_DIR } from './variables.js';
import { broadcast } from '../events.js';

function emitProgress(label, percentage) {
  broadcast('download-progress', { label, percentage: Math.max(0, Math.min(100, Math.round(percentage))) });
}

// --- Status -----------------------------------------------------------------

export function toolsStatus() {
  const groups = binaries.map((b) => {
    const missing = b.names.filter((n) => !fs.existsSync(path.join(BIN_DIR, n)));
    return { names: b.names, label: b.label, missing };
  });
  return {
    ready: groups.every((g) => g.missing.length === 0),
    running: currentRun !== null,
    groups,
  };
}

// --- Download with progress --------------------------------------------------

async function downloadFile(url, destPath, onFraction) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} ${res.statusText} downloading ${url}`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  let received = 0;
  let lastPct = -1;

  const counter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (total > 0) {
        const pct = Math.floor((received / total) * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          onFraction(pct / 100);
        }
      }
      cb(null, chunk);
    },
  });

  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(destPath));
  onFraction(1);
}

// --- Extraction ---------------------------------------------------------------

// On Windows, tar.exe (bsdtar) reads zip natively but NOT 7z ("LZMA codec is
// unsupported"), so Windows archives must be .zip (see variables.js).
function runExtractor(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let err = '';
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}: ${err.trim()}`));
    });
  });
}

async function extractArchive(archivePath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const isZip = path.extname(archivePath).toLowerCase() === '.zip';
  if (process.platform === 'win32') {
    await runExtractor('tar', ['-xf', archivePath, '-C', destDir]);
  } else if (isZip) {
    await runExtractor('unzip', ['-o', archivePath, '-d', destDir]);
  } else {
    await runExtractor('tar', ['-xf', archivePath, '-C', destDir]);
  }
  return destDir;
}

// The binaries live somewhere inside the extracted tree (ffmpeg-*/bin/...,
// MKVToolNix/...). Find them and copy them to BIN_DIR with their final name.
function locateAndInstall(names, extractDir) {
  const found = new Map(); // name -> absolute path found
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (names.includes(entry.name) && !found.has(entry.name)) found.set(entry.name, full);
    }
  };
  walk(extractDir);

  const missing = names.filter((n) => !found.has(n));
  if (missing.length) {
    throw new Error(`The archive did not contain: ${missing.join(', ')}`);
  }
  for (const [name, src] of found) {
    const dest = path.join(BIN_DIR, name);
    fs.copyFileSync(src, dest);
    if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
  }
}

// --- Main flow ----------------------------------------------------------------

function filenameFromUrl(url) {
  const clean = url.split('?')[0].split('#')[0];
  return clean.slice(clean.lastIndexOf('/') + 1);
}

async function runDownload() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const pending = binaries.filter((b) => b.names.some((n) => !fs.existsSync(path.join(BIN_DIR, n))));
  if (!pending.length) return { downloaded: [] };

  const downloaded = [];
  let done = 0;
  for (const group of pending) {
    const label = group.label || group.names[0];
    const basePct = (done / pending.length) * 100;
    const spanPct = 100 / pending.length;
    const report = (fraction) => emitProgress(label, basePct + spanPct * fraction);

    emitProgress(label, basePct);
    const fileUrl = group.url;
    const archiveName = filenameFromUrl(fileUrl);
    const archivePath = path.join(TMP_DIR, archiveName);

    // Plain binary (yt-dlp ships a standalone executable): download straight
    // into BIN_DIR, no extraction. Anything that is not a known archive
    // format is treated as a plain file.
    const isArchive = /\.(7z|zip|tar\.xz|tar\.gz|tgz|tar)$/i.test(archiveName);
    if (!isArchive) {
      await downloadFile(fileUrl, path.join(BIN_DIR, group.names[0]), report);
      if (process.platform !== 'win32') fs.chmodSync(path.join(BIN_DIR, group.names[0]), 0o755);
    } else {
      await downloadFile(fileUrl, archivePath, report);
      emitProgress(label, basePct + spanPct * 1); // download done, extracting now
      const extractDir = path.join(TMP_DIR, 'extract-' + path.parse(archiveName).name);
      try {
        fs.rmSync(extractDir, { recursive: true, force: true });
      } catch { /* nothing to clean */ }
      await extractArchive(archivePath, extractDir);
      locateAndInstall(group.names, extractDir);
      try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { /* best effort */ }
      try { fs.rmSync(archivePath, { force: true }); } catch { /* best effort */ }
    }

    done++;
    downloaded.push(label);
    emitProgress(label, (done / pending.length) * 100);
  }

  // Verify: everything must be in place now, or the run failed.
  const stillMissing = binaries
    .flatMap((b) => b.names)
    .filter((n) => !fs.existsSync(path.join(BIN_DIR, n)));
  if (stillMissing.length) {
    throw new Error(`Tools still missing after download: ${stillMissing.join(', ')}`);
  }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
  return { downloaded };
}

let currentRun = null;

// Idempotent: several callers (startAll, the Retry button) share one run.
export function downloadTools() {
  if (currentRun) return currentRun;
  currentRun = runDownload()
    .then((res) => {
      emitProgress('Done', 100);
      return res;
    })
    .finally(() => { currentRun = null; });
  return currentRun;
}
