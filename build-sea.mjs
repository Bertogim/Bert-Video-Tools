#!/usr/bin/env node
// Build del ejecutable unico (Single Executable Application) de Bert Video Tools.
//
// Uso:
//   node build-sea.mjs                        -> Linux (host: NODE_SEA del env o node-v22 en /tmp/opencode/sea-tools)
//   node build-sea.mjs --win <ruta\node.exe>  -> Windows (host: node.exe v22+ x64)
//
// Que hace:
//   1. Recoge frontend/** y assets/** en un mapa base64 y genera sea-runtime.cjs
//      (el stub que server.js require; en desarrollo no existe).
//   2. Empaqueta server.js + backend + deps (dbus-next, pngjs) en un unico CJS
//      con esbuild -> dist/bundle.cjs.
//   3. Genera el blob con --experimental-sea-config y lo inyecta en una copia
//      del binario de Node con postject (+ fuse de activacion).
//
// NOTA: ffmpeg/ffprobe/yt-dlp NO van dentro: la app los descarga a
// appDataDir/tools en el primer uso, igual que la version normal.

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
// Preferir los binarios instalados en el propio proyecto; si no hay, usar las
// rutas del entorno o las de trabajo locales (/tmp/opencode/sea-tools).
const toolBin = (name, envName, tmpName) => {
  const inProject = path.join(ROOT, 'node_modules', '.bin', name);
  if (fs.existsSync(inProject)) return inProject;
  return process.env[envName] || path.join('/tmp/opencode/sea-tools', tmpName || `node_modules/.bin/${name}`);
};
const POSTJECT_BIN = toolBin('postject', 'POSTJECT_BIN');
const ESBUILD_BIN = toolBin('esbuild', 'ESBUILD_BIN');

const isWin = process.argv.includes('--win');
const hostIdx = process.argv.indexOf('--host');
// Host por defecto: el propio Node con el que corre este script si es 20+
// (ciertos runners ya lo traen); si no, la ruta local de trabajo.
const selfMajor = Number(process.versions.node.split('.')[0]);
const HOST = hostIdx !== -1 ? process.argv[hostIdx + 1]
  : (process.env.NODE_SEA
    || (selfMajor >= 20 ? process.execPath
      : '/tmp/opencode/sea-tools/node-v22.24.0-linux-x64/bin/node'));

if (!fs.existsSync(HOST)) {
  console.error(`Host de Node no encontrado: ${HOST}`);
  console.error('Pasa --host <ruta al binario node v20+> o exporta NODE_SEA.');
  process.exit(1);
}

const hostVer = execFileSync(HOST, ['--version'], { encoding: 'utf-8' }).trim();
if (!/^v2[0-9]/.test(hostVer)) {
  console.error(`El host ${hostVer} no soporta SEA (se necesita Node 20+).`);
  process.exit(1);
}
console.log(`Host SEA: ${HOST} (${hostVer})`);

// ---------- 1. Mapa de assets embebidos (base64) ----------

function walk(dir, base, prefix, out) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    const rel = prefix ? `${prefix}/${name.name}` : name.name;
    if (name.isDirectory()) walk(full, base, rel, out);
    else out.push([rel, fs.readFileSync(full)]);
  }
  return out;
}

const collect = [];
collect.push(...walk(path.join(ROOT, 'frontend'), ROOT, 'frontend', []));
collect.push(...walk(path.join(ROOT, 'assets'), ROOT, 'assets', []));

const assetsObj = collect
  .map(([rel, buf]) => `  ${JSON.stringify(rel)}: ${JSON.stringify(buf.toString('base64'))},`)
  .join('\n');

const runtimeSrc = `// Generado por build-sea.mjs - NO editar ni commitear.
// Mapa base64 de frontend/ y assets/ para el ejecutable SEA.
module.exports = {
  assets: {
${assetsObj}
  },
};
`;
const RUNTIME = path.join(ROOT, 'sea-runtime.cjs');
const STUB = `// Stub para desarrollo: sin assets embebidos (el frontend se sirve desde
// frontend/ en disco). build-sea.mjs regenera este fichero temporalmente con
// el mapa real de assets (base64) durante el bundle y restaura este stub
// al terminar.
module.exports = { assets: null };
`;
fs.writeFileSync(RUNTIME, runtimeSrc);
const totalAssets = collect.reduce((n, [, b]) => n + b.length, 0);
console.log(`Assets embebidos: ${collect.length} ficheros (${(totalAssets / 1024).toFixed(0)} KB crudos)`);

// ---------- 2. Bundle CJS con esbuild ----------

fs.mkdirSync(DIST, { recursive: true });
const bundle = path.join(DIST, 'bundle.cjs');
execFileSync(ESBUILD_BIN, [
  path.join(ROOT, 'server.js'),
  '--bundle',
  '--platform=node',
  '--format=cjs',
  // x11 es dependencia OPCIONAL de dbus-next (solo para sockets X11 directos);
  // en runtime va dentro de un try/catch y no se usa.
  '--external:x11',
  // import.meta no existe en CJS: shimear a __filename (definido en el SEA,
  // que ejecuta el main como CommonJS).
  '--banner:js=var import_meta_url = require("url").pathToFileURL(__filename).href;',
  '--define:import.meta.url=import_meta_url',
  `--outfile=${bundle}`,
  '--log-level=warning',
], { stdio: 'inherit', cwd: ROOT });
// El mapa real ya va dentro del bundle: restaurar el stub de desarrollo.
fs.writeFileSync(RUNTIME, STUB);
console.log(`Bundle: ${bundle} (${(fs.statSync(bundle).size / 1024 / 1024).toFixed(1)} MB)`);

// ---------- 3. Blob SEA ----------

const seaConfig = {
  main: path.relative(ROOT, bundle),
  output: path.relative(ROOT, path.join(DIST, 'sea-prep.blob')),
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
};
fs.writeFileSync(path.join(ROOT, 'sea-config.json'), JSON.stringify(seaConfig, null, 2));
execFileSync(HOST, ['--experimental-sea-config', 'sea-config.json'], { stdio: 'inherit', cwd: ROOT });
const blob = path.join(DIST, 'sea-prep.blob');
console.log(`Blob: ${blob} (${(fs.statSync(blob).size / 1024 / 1024).toFixed(1)} MB)`);

// ---------- 4. Inyeccion en copia del host ----------

const exeName = isWin ? 'BertVideoTools.exe' : 'BertVideoTools';
const outExe = path.join(DIST, exeName);
fs.copyFileSync(HOST, outExe);
if (!isWin) fs.chmodSync(outExe, 0o755);

const blobName = crypto.randomBytes(8).toString('hex'); // nombre de recurso arbitrario
const postjectArgs = [
  outExe,
  'NODE_SEA_BLOB',
  blob,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
];
execFileSync(POSTJECT_BIN, postjectArgs, { stdio: 'inherit' });

// Limpieza final (por si algo fallo antes de restaurar el stub).
fs.writeFileSync(RUNTIME, STUB);

console.log(`Listo: ${outExe} (${(fs.statSync(outExe).size / 1024 / 1024).toFixed(1)} MB)`);
console.log(`Smoke: HOME=/tmp/opencode/seahome ${outExe} --no-tray`);
