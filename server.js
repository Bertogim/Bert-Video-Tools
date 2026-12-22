import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { handleCommand } from './backend/api.js';
import { addClient, removeClient, broadcast } from './backend/events.js';
import { startTray } from './backend/modules/tray.js';

// En el ejecutable SEA (build-sea.mjs) este modulo lleva el frontend y el
// icono embebidos en base64. En desarrollo es un stub que exporta null.
import seaRuntime from './sea-runtime.cjs';
const SEA = seaRuntime;
const SEA_ASSETS = SEA && SEA.assets ? SEA.assets : null;

// ESM: __dirname no existe; en el bundle SEA esbuild lo restaura solo.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PUBLIC_DIR = path.join(__dirname, 'frontend');
const ASSETS_DIR = path.join(__dirname, 'assets');

// Misma carpeta de datos que la version Tauri, para poder reutilizar
// los modulos del backend (jobs, ffmpeg, compresor...) en los proximos pasos.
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

// Persistencia del puerto elegido: la proxima vez se intenta primero el
// puerto guardado, y si esta ocupado se busca otro(sumando +1).
const PORT_FILE = path.join(appDataDir, 'standalone-port.json');
const BASE_PORT = 25000;
const MAX_PORT = 25100; // tope para no escanear infinito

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

// --- Instancia unica: candado atomico (O_EXCL) ------------------------------
// Un unico proceso puede crear el lock; los demas ven el PID vivo, abren el
// navegador en la instancia existente y se cierran. El lock es la unica
// fuente de verdad: nada de sondas a puertos ni PID files sueltos.
const LOCK_FILE = path.join(appDataDir, 'standalone.lock');
const REPLACE = process.argv.includes('--replace');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // existe pero es de otro usuario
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
    const fd = fs.openSync(LOCK_FILE, 'wx'); // EEXIST si ya hay lock
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') return true; // no bloquear el arranque
    const lock = readLock();
    if (lock && pidAlive(lock.pid)) return false; // ya hay instancia viva
    try { fs.unlinkSync(LOCK_FILE); } catch { /* nada */ }
    return acquireLock(); // lock stale: un reintento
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

// --replace: cerrar la instancia anterior barriendo los puertos conocidos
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
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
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
  // Rutas limpias: /foo.html redirige (301) a /foo, y /index.html a /
  if (pathname.endsWith('.html')) {
    const target = pathname === '/index.html' ? '/' : pathname.slice(0, -5);
    res.writeHead(301, { 'Location': target });
    res.end();
    return;
  }

  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';

  // /assets/* sale de la carpeta assets/ de la raiz (icono, etc.); el resto
  // de frontend/. En modo SEA (ejecutable unico) los dos salen del mapa
  // embebido en base64 y no se toca el disco.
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
    // Sin extension: probar con .html (p.ej. /downloading -> /downloading.html)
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

  // Sin extension: probar con .html (p.ej. /downloading -> /downloading.html)
  if (!isAsset && !path.extname(relPath) && fs.existsSync(path.join(baseDir, relPath + '.html'))) {
    relPath = relPath + '.html';
  }

  // Proteccion contra path traversal: la ruta resuelta debe quedar dentro de
  // la carpeta base.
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

  // --- --replace: cerrar primero la instancia anterior, si la hay ----------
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

  // --- Instancia unica: si el lock ya existe y esta vivo, somos el segundo -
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

    // API minima de momento (se ampliara en el paso 2)
    if (pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, port: server.address().port, pid: process.pid, appDataDir }));
      return;
    }

    // Usado por `node server.js --replace` para cerrar la instancia anterior
    if (pathname === '/api/shutdown' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, bye: true }));
      setTimeout(() => process.exit(0), 200);
      return;
    }

    // SSE: eventos del backend al navegador (sustituye a listen('backend-event'))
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

    // API de comandos (sustituye a invoke('send_request', {cmd, args}))
    if (pathname === '/api/cmd' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
      req.on('end', async () => {
        try {
          const msg = JSON.parse(body || '{}');
          const result = await handleCommand(msg.cmd, msg.args || {});
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          // Ojo: null es una respuesta valida (dialogo cancelado) -> no usar ??
          res.end(JSON.stringify({ id: msg.id ?? 0, data: result === undefined ? { success: true } : result }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ id: 0, data: null, error: e && e.message ? e.message : String(e) }));
        }
      });
      return;
    }

    // Servir archivos locales por ruta (sustituye a convertFileSrc): /local/<ruta url-encoded>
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

  // Orden de prueba: 1) puerto guardado (ya cargado arriba), 2) 25000, 25001, 25002...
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
      if (err.code !== 'EADDRINUSE') break; // error distinto a "puerto ocupado": no seguimos
      console.log(`Puerto ${port} ocupado, probando +1...`);
    }
  }

  if (chosen === null) {
    console.error('No se encontro ningún puerto libre entre', BASE_PORT, 'y', MAX_PORT);
    console.error('Último error:', lastError && lastError.message);
    process.exit(1);
  }

  savePort(chosen);
  updateLock(chosen);
  process.on('exit', releaseLock);

  // Bandeja del sistema: icono en el tray (clic = navegador, derecho = salir).
  // Vive en este proceso (Node puro); si falla, la app sigue funcionando.
  // En modo SEA no hay carpeta assets/ en disco: el PNG sale del mapa embebido
  // y el .ico (que el tray de Windows necesita en disco) se extrae una vez a
  // la carpeta de datos.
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
  const url = `http://localhost:${chosen}`;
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
