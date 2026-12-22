/**
 * Logger del frontend.
 *
 * Escribe en `frontend-logs`, dentro de la carpeta de datos de la app (la misma
 * que contiene `Output`), mediante el comando `log_frontend` de Rust.
 *
 * - Envuelve la consola para no perder ni un `console.log`.
 * - Captura errores no controlados y promesas rechazadas sin manejar.
 * - Agrupa las lineas en lotes para no invocar el comando por cada mensaje.
 *
 * Se carga lo primero posible (antes que bridge.js) para no perder el arranque.
 */


const MAX_BATCH = 40;
const FLUSH_INTERVAL_MS = 700;

let buffer = [];
let flushTimer = null;
let sinkAvailable = true;
let hookInstalled = false;

function formatArgs(args) {
  return args
    .map((value) => {
      if (typeof value === 'string') return value;
      if (value instanceof Error) return `${value.name}: ${value.message}`;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })
    .join(' ');
}

function flush() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!buffer.length) return;

  const lines = buffer;
  buffer = [];

  if (!sinkAvailable) return;

  fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 0, cmd: 'log_frontend', args: { lines } }) })
    .catch((err) => {
      // Si el comando no existe (build viejo) o la app esta cerrandose,
      // dejamos de intentar para no ensuciar la consola con errores.
      sinkAvailable = false;
      console.warn('[logger] no se pudo escribir en frontend-logs:', err);
    });
}

function enqueue(origin, args) {
  const line = `[${origin}] ${formatArgs(args)}`;
  buffer.push(line);

  // In-memory backup in case the command fails: it still shows up in devtools.
  if (!sinkAvailable) {
    console.warn('[logger sin destino]', line);
  }

  if (buffer.length >= MAX_BATCH) {
    flush();
  } else if (!flushTimer) {
    flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }
}

function installConsoleHook() {
  if (hookInstalled) return;
  hookInstalled = true;

  const original = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    original[level] = console[level].bind(console);
    console[level] = (...args) => {
      enqueue(level.toUpperCase(), args);
      original[level](...args);
    };
  }

  window.addEventListener('error', (event) => {
    const where = event.filename ? ` (${event.filename}:${event.lineno})` : '';
    enqueue('UNCAUGHT', [`${event.message}${where}`]);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    enqueue('UNHANDLED_REJECTION', [
      reason instanceof Error ? `${reason.name}: ${reason.message}` : reason,
    ]);
  });

  // No perder lo ultimo si la app se cierra con lineas pendientes.
  window.addEventListener('beforeunload', () => {
    if (buffer.length) {
      // `sendBeacon` no aplica a Tauri IPC: se hace un envio sincrono best-effort.
      flush();
    }
  });
}

export function initLogger() {
  if (hookInstalled) return;
  installConsoleHook();
  enqueue('INFO', ['Frontend iniciado', `href=${window.location.pathname}`]);
}

/** Envia una linea inmediata (para diagnostico de arranque). */
export function logNow(origin, ...args) {
  enqueue(origin, args);
  flush();
}

export { flush as flushLogs };

// Se instala al importarse, no cuando main.js llama a initLogger(). Los
// imports de un modulo de ES se evaluan antes que su cuerpo, asi que
// `import './bridge.js'` en main.js corria bridge ANTES de que llegara el
// initLogger() de la linea siguiente y se perdia todo el arranque. Como
// bridge.js tambien importa este modulo, el hook queda puesto en el momento
// justo: antes de que bridge.js ejecute su codigo de nivel superior.
initLogger();
