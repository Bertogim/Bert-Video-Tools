#!/usr/bin/env node
// Build of the Windows portable version: lightweight ZIP (~33 MB) with
//   BertVideoTools.exe  (~20 KB launcher: finds node and launches server.js)
//   server.js + backend/ + frontend/ + assets/ + node_modules/ (plain JS)
//   runtime/node.exe    (official Node, the reason nothing has to be installed)
//
// Usage: node build-win.mjs [path/to/node.exe]
//        (defaults to /tmp/opencode/sea-tools/node.exe v22 x64)
//
// The launcher is compiled with mingw-w64 (x86_64-w64-mingw32-gcc). If it is
// not installed, the .c is copied and a warning is printed: the ZIP is still
// generated, just without the launcher.

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'win-portable');
const HOST_NODE = process.argv[2] || process.env.NODE_WIN || '/tmp/opencode/sea-tools/node.exe';

if (!fs.existsSync(HOST_NODE)) {
  console.error(`Windows node.exe not found: ${HOST_NODE}`);
  console.error('Download the ZIP from https://nodejs.org/dist/ and pass the path: node build-win.mjs /path/node.exe');
  process.exit(1);
}

// ---------- 1. Compile the launcher (mingw-w64) ----------

const GCC = 'x86_64-w64-mingw32-gcc';
let launcher = null;
try {
  execFileSync('which', [GCC], { stdio: 'pipe' });
  fs.mkdirSync(DIST, { recursive: true });
  const res = path.join(DIST, 'launcher.res.o');
  execFileSync('x86_64-w64-mingw32-windres', ['-I', path.join(ROOT, 'assets'),
    path.join(ROOT, 'win', 'launcher.rc'), '-O', 'coff', '-o', res], { cwd: ROOT, stdio: 'inherit' });
  launcher = path.join(DIST, 'BertVideoTools-launcher.exe');
  execFileSync(GCC, [
    path.join(ROOT, 'win', 'launcher.c'), res,
    '-O2', '-s', '-mwindows', '-static', '-static-libgcc',
    '-lshell32', '-luser32', '-lkernel32',
    '-o', launcher,
  ], { stdio: 'inherit' });
  console.log(`Launcher: ${(fs.statSync(launcher).size / 1024).toFixed(0)} KB`);
} catch (e) {
  console.error('WARNING: could not compile the launcher (mingw-w64 missing?).');
  console.error(e.message);
}

// ---------- 2. Assemble the portable tree ----------

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(path.join(STAGE, 'runtime'), { recursive: true });

for (const item of ['server.js', 'package.json', 'sea-runtime.cjs', 'backend', 'frontend', 'assets', 'node_modules']) {
  fs.cpSync(path.join(ROOT, item), path.join(STAGE, item), { recursive: true });
}
fs.copyFileSync(HOST_NODE, path.join(STAGE, 'runtime', 'node.exe'));
if (launcher) fs.copyFileSync(launcher, path.join(STAGE, 'BertVideoTools.exe'));

// ---------- 3. ZIP ----------

const zipPath = path.join(DIST, 'BertVideoTools-windows.zip');
fs.rmSync(zipPath, { force: true });
execFileSync('zip', ['-9', '-r', '-q', zipPath, '.'], { cwd: STAGE, stdio: 'inherit' });

const mb = (p) => (fs.statSync(p).size / 1024 / 1024).toFixed(1) + ' MB';
console.log(`Portable folder: ${STAGE}`);
console.log(`ZIP: ${zipPath} (${mb(zipPath)})`);
