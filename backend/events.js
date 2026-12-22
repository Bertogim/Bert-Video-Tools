// Hub de eventos servidor -> navegador (SSE).
// Sustituye al process.stdout.write + listen('backend-event') de Tauri.
const clients = new Set();

export function addClient(res) {
  clients.add(res);
}

export function removeClient(res) {
  clients.delete(res);
}

// Envia un evento a todos los navegadores conectados.
export function broadcast(action, message) {
  const payload = 'data: ' + JSON.stringify({ data: { action: action, message: message } }) + '\n\n';
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

export function clientCount() {
  return clients.size;
}
