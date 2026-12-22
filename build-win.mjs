#!/usr/bin/env node
// Build de la version portable de Windows: ZIP ligero (~33 MB) con
//   BertVideoTools.exe  (launcher de ~20 KB: busca node y lanza server.js)
//   server.js + backend/ + frontend/ + assets/ + node_modules/ (JS puro)
//   runtime/node.exe    (Node oficial, el que hace que no haya que instalar nada)
//
// Uso: node build-win.mjs [ruta/a/node.exe]
//      (por defecto /tmp/opencode/sea-tools/node.exe v22 x64)
//
// El launcher se compila con mingw-w64 (x86_64-w64-mingw32-gcc). Si no esta
// instalado, se copia el .c y se avisa: el ZIP se genera igual sin launcher.

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'win-portable');
const HOST_NODE = process.argv[2] || process.env.NODE_WIN || '/tmp/opencode/sea-tools/node.exe';

if (!fs.existsSync(HOST_NODE)) {
  console.error(`No se encontro node.exe de Windows: ${HOST_NODE}`);
  console.error('Descarga el ZIP de https://nodejs.org/dist/ y pasa la ruta: node build-win.mjs /ruta/node.exe');
  process.exit(1);
}

// ---------- 1. Compilar el launcher (mingw-w64) ----------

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
  console.error('AVISO: no se pudo compilar el launcher (falta mingw-w64?).');
  console.error(e.message);
}

// ---------- 2. Montar el arbol portable ----------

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
console.log(`Carpeta portable: ${STAGE}`);
console.log(`ZIP: ${zipPath} (${mb(zipPath)})`);
