/**
 * Frontend logger.
 *
 * Writes to `frontend-logs` inside the app data folder (the same one holding
 * `Output`) through the `log_frontend` command.
 *
 * - Wraps the console so no `console.log` is lost.
 * - Captures uncaught errors and unhandled promise rejections.
 * - Batches lines so the command is not invoked per message.
 *
 * Loaded as early as possible (before bridge.js) so startup is not lost.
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
      // If the command does not exist (old build) or the app is shutting down,
      // stop trying to avoid spamming the console with errors.
      sinkAvailable = false;
      console.warn('[logger] could not write to frontend-logs:', err);
    });
}

function enqueue(origin, args) {
  const line = `[${origin}] ${formatArgs(args)}`;
  buffer.push(line);

  // In-memory backup in case the command fails: it still shows up in devtools.
  if (!sinkAvailable) {
    console.warn('[logger no sink]', line);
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

  // Do not lose the last lines if the app closes with a pending buffer.
  window.addEventListener('beforeunload', () => {
    if (buffer.length) {
      // `sendBeacon` does not apply here: a best-effort synchronous flush is used.
      flush();
    }
  });
}

export function initLogger() {
  if (hookInstalled) return;
  installConsoleHook();
  enqueue('INFO', ['Frontend started', `href=${window.location.pathname}`]);
}

/** Sends one line immediately (for startup diagnostics). */
export function logNow(origin, ...args) {
  enqueue(origin, args);
  flush();
}

export { flush as flushLogs };

// Installed on import, not when main.js calls initLogger(). The imports of an
// ES module are evaluated before its body, so `import './bridge.js'` in
// main.js ran bridge BEFORE the initLogger() on the next line was reached and
// the whole startup log was lost. Since bridge.js also imports this module,
// the hook is in place exactly before bridge.js runs its top-level code.
initLogger();
