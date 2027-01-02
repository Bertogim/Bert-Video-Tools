import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { format } from 'util';
import { fileURLToPath } from 'url';
import { handleCommand } from './backend/api.js';
import { addClient, removeClient, broadcast } from './backend/events.js';
import { startTray } from './backend/modules/tray.js';

// In the SEA executable (build-sea.mjs) this module carries the frontend
// and the icon embedded in base64. In development it is a stub exporting null.
import seaRuntime from './sea-runtime.cjs';
const SEA = seaRuntime;
const SEA_ASSETS = SEA && SEA.assets ? SEA.assets : null;

// ESM: __dirname does not exist; in the SEA bundle esbuild restores it on its own.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PUBLIC_DIR = path.join(__dirname, 'frontend');
const ASSETS_DIR = path.join(__dirname, 'assets');

// Same data folder as the Tauri version, so the backend modules (jobs,
// ffmpeg, compressor...) can be reused in the coming steps.
const APPDATA_NAME = 'bertogim-video-tools';
const userHome = os.homedir();
let appDataDir;
if (process.platform === 'win32') {
  appDataDir = path.join(process.env.APPDATA, APPDATA_NAME, 'Video');
} else if (process.platform === 'darwin') {
  appDataDir = path.join(userHome, 'Library', 'Application Support', APPDATA_NAME, 'Video');
} else {
  appDataDir = path.join(userHome, '.local', 'share', APPDATA_NAME, 'Video');
}
fs.mkdirSync(appDataDir, { recursive: true });

// --- No-console logging (Windows GUI build) ---------------------------------
// The Windows exe is built with the PE GUI subsystem (see build-sea.mjs): no
// console window opens, but stdout/stderr are then invalid handles and every
// log would be lost. Detect it and mirror the console output to a file.
if (process.platform === 'win32') {
  // Swallow async errors from dead console streams instead of crashing.
  for (const stream of [process.stdout, process.stderr]) {
    if (stream && typeof stream.on === 'function') stream.on('error', () => {});
  }
}
function stdioIsUsable() {
  try { fs.fstatSync(2); return true; } catch { return false; }
}
// Mirror whenever stdout is not a real console: covers the GUI exe (handles
// may even look "usable" to fstat but go nowhere), Task Scheduler launches
// and any piped/detached start. A real terminal keeps plain console output.
if (process.platform === 'win32' && (!process.stdout.isTTY || !stdioIsUsable())) {
  const LOG_FILE = path.join(appDataDir, 'app-log.txt');
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) {
      fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.txt$/, '.old.txt'));
    }
  } catch { /* rotation is best-effort */ }
  const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
  for (const name of ['log', 'info', 'warn', 'error']) {
    const original = console[name].bind(console);
    console[name] = (...args) => {
      try {
        logStream.write(`[${new Date().toISOString()}] ${name}: ${args.map((a) => (typeof a === 'string' ? a : format(a))).join(' ')}\n`);
      } catch { /* file logging is best-effort */ }
      try { original(...args); } catch { /* no console attached */ }
    };
  }
}

// Persist the chosen port: next time the saved port is tried first, and
// when it is busy another one is looked up (+1).
const PORT_FILE = path.join(appDataDir, 'standalone-port.json');
const BASE_PORT = 25000;
const MAX_PORT = 25100; // cap so the scan is not endless

function loadSavedPort() {
  try {
    const data = JSON.parse(fs.readFileSync(PORT_FILE, 'utf-8'));
    if (Number.isInteger(data.port)) return data.port;
  } catch { /* no hay puerto guardado todavia */ }
  return null;
}

function savePort(port) {
  try {
    fs.writeFileSync(PORT_FILE, JSON.stringify({ port, savedAt: new Date().toISOString() }, null, 2));
  } catch (e) {
    console.error('No se pudo guardar el puerto elegido:', e.message);
  }
}

// --- Single instance: atomic lock (O_EXCL) ----------------------------------
// A single process can create the lock; the rest see the live PID, open the
// browser on the existing instance and exit. The lock is the single source
// of truth: no port probes, no loose PID files.
const LOCK_FILE = path.join(appDataDir, 'standalone.lock');
const REPLACE = process.argv.includes('--replace');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // exists but owned by another user
}

function readLock() {
  try {
    const data = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf-8'));
    if (Number.isInteger(data.pid)) return data;
  } catch { /* no existe o esta corrupto */ }
  return null;
}

function acquireLock() {
  try {
    const fd = fs.openSync(LOCK_FILE, 'wx'); // EEXIST when a lock already exists
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') return true; // never block startup
    const lock = readLock();
    if (lock && pidAlive(lock.pid)) return false; // a live instance already exists
    try { fs.unlinkSync(LOCK_FILE); } catch { /* nada */ }
    return acquireLock(); // stale lock: one retry
  }
}

function updateLock(port) {
  try { fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, port })); } catch { /* nada */ }
}

function releaseLock() {
  try {
    const lock = readLock();
    if (lock && lock.pid === process.pid) fs.unlinkSync(LOCK_FILE);
  } catch { /* nada */ }
}

async function instanceInfo(port) {
  try {
    const res = await fetch(`http://localhost:${port}/api/info`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

// --replace: close the previous instance by sweeping the known ports
async function shutdownRunning(lock) {
  const ports = new Set();
  const saved = loadSavedPort();
  if (saved) ports.add(saved);
  if (Number.isInteger(lock.port)) ports.add(lock.port);
  for (let p = BASE_PORT; p <= BASE_PORT + 20; p++) ports.add(p);
  for (const p of ports) {
    try {
      await fetch(`http://127.0.0.1:${p}/api/shutdown`, { method: 'POST', signal: AbortSignal.timeout(800) });
    } catch { /* no responde: no es nuestra instancia */ }
  }
  for (let i = 0; i < 50 && pidAlive(lock.pid); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (pidAlive(lock.pid)) {
    try { process.kill(lock.pid, 'SIGKILL'); } catch { /* nada */ }
  }
  try { fs.unlinkSync(LOCK_FILE); } catch { /* nada */ }
}

function openBrowser(url) {
  // .unref() so the helper never keeps the server alive, and an error
  // handler so a missing xdg-open (headless machines) cannot crash the app.
  const safe = (child) => { child.unref(); child.on('error', () => { }); return child; };
  if (process.platform === 'win32') {
    safe(spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }));
  } else if (process.platform === 'darwin') {
    safe(spawn('open', [url], { detached: true, stdio: 'ignore' }));
  } else {
    safe(spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }));
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function serveStatic(req, res, pathname) {
  // Clean URLs: /foo.html redirects (301) to /foo, and /index.html to /
  if (pathname.endsWith('.html')) {
    const target = pathname === '/index.html' ? '/' : pathname.slice(0, -5);
    res.writeHead(301, { 'Location': target });
    res.end();
    return;
  }

  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';

  // /assets/* is served from the root assets/ folder (icon, etc.); the rest
  // from frontend/. In SEA mode (single executable) both come from the
  // base64 embedded map and the disk is never touched.
  const isAsset = rel.startsWith('/assets/');
  const baseDir = isAsset ? ASSETS_DIR : PUBLIC_DIR;
  let relPath = isAsset ? rel.slice('/assets/'.length) : rel;
  const keyFor = (p) => (isAsset ? 'assets/' : 'frontend/') + String(p).replace(/^\/+/, '');

  if (SEA_ASSETS) {
    if (relPath.includes('..')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    let key = keyFor(relPath);
    // No extension: try with .html (e.g. /downloading -> /downloading.html)
    if (!(key in SEA_ASSETS) && !isAsset && !path.extname(relPath) && (keyFor(relPath + '.html') in SEA_ASSETS)) {
      key = keyFor(relPath + '.html');
    }
    const b64 = SEA_ASSETS[key];
    if (b64 == null) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - no encontrado: ' + rel);
      return;
    }
    const ext = path.extname(key).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(Buffer.from(b64, 'base64'));
    return;
  }

  // No extension: try with .html (e.g. /downloading -> /downloading.html)
  if (!isAsset && !path.extname(relPath) && fs.existsSync(path.join(baseDir, relPath + '.html'))) {
    relPath = relPath + '.html';
  }

  // Path traversal protection: the resolved path must stay inside the
  // base folder.
  const filePath = path.resolve(baseDir, '.' + (relPath.startsWith('/') ? relPath : '/' + relPath));
  if (!filePath.startsWith(baseDir + path.sep) && filePath !== baseDir) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - no encontrado: ' + rel);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}


async function main() {
  const saved = loadSavedPort();
  const argvPaths = process.argv.slice(2).filter((a) => !a.startsWith('--') && fs.existsSync(a));

  // --- --replace: close the previous instance first, if any ----------------
  if (REPLACE) {
    const old = readLock();
    if (old && old.pid !== process.pid && pidAlive(old.pid)) {
      console.log(`--replace: cerrando la instancia anterior (PID ${old.pid})...`);
      await shutdownRunning(old);
      console.log('Instancia anterior cerrada.');
    } else {
      try { fs.unlinkSync(LOCK_FILE); } catch { /* lock stale o inexistente */ }
    }
  }

  // --- Single instance: if the lock exists and is alive, we are the second -
  if (!acquireLock()) {
    const lock = readLock();
    let port = (lock && lock.port) || saved || BASE_PORT;
    const info = await instanceInfo(port);
    if (info) port = info.port;
    const url = `http://localhost:${port}`;
    console.log(`Ya hay una instancia corriendo en ${url} (PID ${lock ? lock.pid : '?'})`);
    console.log('Abriendo el navegador en ella. Usa --replace para reiniciarla.');
    openBrowser(argvPaths.length ? `${url}/?open=${encodeURIComponent(argvPaths[0])}` : url);
    if (argvPaths.length) {
      fetch(`${url}/api/cmd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 1, cmd: 'openPaths', args: { paths: argvPaths } }),
      }).catch(() => {});
    }
    process.exit(0);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;

    // Minimal API for now (expanded in step 2)
    if (pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, port: server.address().port, pid: process.pid, appDataDir }));
      return;
    }

    // Used by `node server.js --replace` to close the previous instance
    if (pathname === '/api/shutdown' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, bye: true }));
      setTimeout(() => process.exit(0), 200);
      return;
    }

    // SSE: backend events to the browser (replaces listen('backend-event'))
    if (pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write('retry: 3000\n\n');
      addClient(res);
      req.on('close', () => removeClient(res));
      return;
    }

    // Command API (replaces invoke('send_request', {cmd, args}))
    if (pathname === '/api/cmd' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
      req.on('end', async () => {
        try {
          const msg = JSON.parse(body || '{}');
          // Trace every incoming command with its origin: HTTP is the only way
          // commands reach the backend, so this answers "who fired that?".
          console.log(`[cmd] ${new Date().toISOString()} from ${req.socket.remoteAddress} cmd=${msg.cmd} id=${msg.id ?? 0}`);
          const result = await handleCommand(msg.cmd, msg.args || {});
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          // Careful: null is a valid response (cancelled dialog) -> do not use ??
          res.end(JSON.stringify({ id: msg.id ?? 0, data: result === undefined ? { success: true } : result }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ id: 0, data: null, error: e && e.message ? e.message : String(e) }));
        }
      });
      return;
    }

    // Serve local files by path (replaces convertFileSrc): /local/<url-encoded path>
    if (pathname.startsWith('/local/')) {
      const filePath = decodeURIComponent(pathname.slice('/local/'.length));
      if (!path.isAbsolute(filePath) || !fs.existsSync(filePath)) {
        res.writeHead(404); res.end('Not found'); return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    // CORS preflight
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      });
      res.end();
      return;
    }

    serveStatic(req, res, pathname);
  });

  // Probe order: 1) saved port (loaded above), 2) 25000, 25001, 25002...
  const candidates = [];
  if (saved) candidates.push(saved);
  for (let p = BASE_PORT; p <= MAX_PORT; p++) {
    if (!candidates.includes(p)) candidates.push(p);
  }

  let chosen = null;
  let lastError = null;
  for (const port of candidates) {
    try {
      await tryListen(server, port);
      chosen = port;
      break;
    } catch (err) {
      lastError = err;
      if (err.code !== 'EADDRINUSE') break; // not a "port busy" error: stop probing
      console.log(`Puerto ${port} ocupado, probando +1...`);
    }
  }

  if (chosen === null) {
    console.error('No free port found between', BASE_PORT, 'and', MAX_PORT);
    console.error('Último error:', lastError && lastError.message);
    process.exit(1);
  }

  savePort(chosen);
  updateLock(chosen);
  process.on('exit', releaseLock);

  // System tray: icon in the tray (left click = browser, right click = quit).
  // Lives in this process (pure Node); if it fails, the app keeps running.
  // In SEA mode there is no assets/ folder on disk: the PNG comes from the
  // embedded map and the .ico (which the Windows tray needs on disk) is
  // extracted once to the data folder.
  const url = `http://localhost:${chosen}`;

  // Open the UI in the browser. A fresh instance always does it: without
  // this, the first launch only left the server + tray running and the user
  // had to start the program a second time to see the window.
  // --no-browser skips it (CI, servers, tests).
  if (!process.argv.includes('--no-browser')) {
    openBrowser(argvPaths.length ? `${url}/?open=${encodeURIComponent(argvPaths[0])}` : url);
  }

  const SEA_ICO = path.join(appDataDir, 'icon.ico');
  let iconPng = null;
  if (fs.existsSync(path.join(ASSETS_DIR, 'icon.png'))) {
    iconPng = fs.readFileSync(path.join(ASSETS_DIR, 'icon.png'));
  } else if (SEA_ASSETS && SEA_ASSETS['assets/icon.png']) {
    iconPng = Buffer.from(SEA_ASSETS['assets/icon.png'], 'base64');
  }
  let iconIcoPath = path.join(ASSETS_DIR, 'icon.ico');
  if (!fs.existsSync(iconIcoPath) && SEA_ASSETS && SEA_ASSETS['assets/icon.ico']) {
    try {
      if (!fs.existsSync(SEA_ICO)) fs.writeFileSync(SEA_ICO, Buffer.from(SEA_ASSETS['assets/icon.ico'], 'base64'));
      iconIcoPath = SEA_ICO;
    } catch { /* sin .ico: el tray de Windows arranca sin icono */ }
  }
  startTray({
    port: chosen,
    url,
    onOpen: () => openBrowser(url),
    onQuit: () => setTimeout(() => process.exit(0), 200),
    iconPng,
    iconIcoPath,
    appDataDir,
  }).catch(() => {});
  console.log(`Bert Video Tools escuchando en ${url}`);
  console.log(`Carpeta de datos: ${appDataDir}`);
  console.log(`Puerto guardado en: ${PORT_FILE}`);
}

main().catch((e) => {
  console.error('Error arrancando el servidor:', e);
  process.exit(1);
});
