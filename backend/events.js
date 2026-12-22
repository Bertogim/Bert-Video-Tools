// Server -> browser event hub (SSE).
// Replaces Tauri's process.stdout.write + listen('backend-event').
const clients = new Set();

export function addClient(res) {
  clients.add(res);
}

export function removeClient(res) {
  clients.delete(res);
}

// Sends an event to every connected browser.
export function broadcast(action, message) {
  const payload = 'data: ' + JSON.stringify({ data: { action: action, message: message } }) + '\n\n';
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

export function clientCount() {
  return clients.size;
}
