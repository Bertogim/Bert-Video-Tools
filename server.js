import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { handleCommand } from './backend/api.js';
import { addClient, removeClient, broadcast } from './backend/events.js';

// El servidor de streaming vive en este mismo proceso: una excepcion no
// capturada en un handler HTTP tumbaria la app entera. Loguear y seguir.
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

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

// --- Instancia unica -------------------------------------------------------
const PID_FILE = path.join(appDataDir, 'standalone.pid');
const REPLACE = process.argv.includes('--replace');

function writePidFile() {
  try { fs.writeFileSync(PID_FILE, String(process.pid)); } catch { /* no bloquear arranque */ }
}

function removePidFile() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf-8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch { /* nada */ }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // existe pero es de otro usuario
}

async function instanceInfo(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/info`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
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
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';

  // Proteccion contra path traversal: la ruta resuelta debe quedar dentro de public/
  const filePath = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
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


// --- Bandeja del sistema ----------------------------------------------------
let trayProc = null;
function startTray(port) {
  if (process.argv.includes('--no-tray')) return;
  const trayScript = path.join(__dirname, 'scripts', 'tray.py');
  if (!fs.existsSync(trayScript)) return;
  try {
    trayProc = spawn('python3', [trayScript, String(port)], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0' },
    });
    trayProc.unref();
    process.on('exit', () => { try { trayProc && trayProc.kill(); } catch {} });
    console.log('Bandeja del sistema iniciada (clic = abrir, menu derecho = salir)');
  } catch (e) {
    console.error('No se pudo iniciar la bandeja:', e.message);
  }
}

async function main() {
  // --- Comprobar si ya hay una instancia corriendo -------------------------
  const saved = loadSavedPort();
  let running = null;
  if (saved) {
    const info = await instanceInfo(saved);
    let alive = !!info;
    if (info && fs.existsSync(PID_FILE)) {
      const pid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10);
      alive = Number.isInteger(pid) && pidAlive(pid);
    }
    if (alive) running = { port: saved, info };
  }

  const argvPaths = process.argv.slice(2).filter((a) => !a.startsWith('--') && fs.existsSync(a));

  if (running && !REPLACE) {
    const url = `http://127.0.0.1:${running.port}`;
    console.log(`Ya hay una instancia de Bert Video Tools corriendo en ${url} (PID ${running.info?.pid}).`);
    console.log('Abriendo el navegador en esa instancia. Usa --replace para reiniciarla.');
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

  if (running && REPLACE) {
    console.log(`Cerrando la instancia existente en el puerto ${running.port} (--replace)...`);
    try {
      await fetch(`http://127.0.0.1:${running.port}/api/shutdown`, { method: 'POST', signal: AbortSignal.timeout(3000) });
    } catch { /* si no responde, se comprueba con el PID */ }
    // Esperar a que el proceso anterior muera (max 5 s)
    const pid = running.info?.pid;
    for (let i = 0; i < 50; i++) {
      if (Number.isInteger(pid) && !pidAlive(pid)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    removePidFile();
    console.log('Instancia anterior cerrada.');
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
  writePidFile();
  process.on('exit', removePidFile);

  // Bandeja del sistema: icono en el tray (clic = navegador, derecho = salir)
  startTray(chosen);
  const url = `http://127.0.0.1:${chosen}`;
  console.log(`Bert Video Tools escuchando en ${url}`);
  console.log(`Carpeta de datos: ${appDataDir}`);
  console.log(`Puerto guardado en: ${PORT_FILE}`);
}

main().catch((e) => {
  console.error('Error arrancando el servidor:', e);
  process.exit(1);
});
