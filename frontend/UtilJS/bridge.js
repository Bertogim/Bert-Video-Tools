// Frontend bridge in the standalone version (no Tauri).
// Replaces @tauri-apps/api: invoke -> POST /api/cmd, listen -> EventSource /api/events.
import { logNow } from './logger.js';

let reqId = 0;

async function backendCommand(cmd, args = {}) {
  try {
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ++reqId, cmd, args }),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error);
    console.log(`[ipc ok] ${cmd}`, json.data);
    return json.data;
  } catch (error) {
    console.error(`[ipc error] ${cmd}:`, error);
    throw error;
  }
}

// --- Native dialogs via the server (zenity / PowerShell) -------------------
async function OPEN_FILE(type, multiple) {
  const extensions = type === 'Video'
    ? ['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'mpg', 'mpeg', 'm4v', '3gp', '3g2', 'ts', 'mts', 'm2ts', 'asf', 'f4v', 'mxf', 'ogv', 'ogm', 'vob', 'dv', 'avif', 'gxf', 'nut', 'ismv', 'ps', 'y4m', 'm2t']
    : [];
  return backendCommand('openFile', { type, multiple, extensions });
}

async function SAVE_FILE(name, extensions) {
  return backendCommand('saveFile', { name, extensions });
}

async function OPEN_DIRECTORY(multiple = false) {
  return backendCommand('openDirectory', { multiple });
}

// --- Local paths served by the server itself -------------------------------
function LOCAL_PATH_TO_URL(p) {
  if (!p) return null;
  const normalized = String(p).replace(/\\/g, '/').trim();
  return '/local/' + encodeURIComponent(normalized);
}

// --- Clipboard --------------------------------------------------------------
async function READ_CLIPBOARD() {
  try {
    return await backendCommand('readClipboard');
  } catch (e) {
    console.error('Error reading clipboard:', e);
    return null;
  }
}

// --- Drag & drop: browsers give no paths, so we use a text box --------------
// The picker (video-file-picker.js) calls onDragDrop with a callback that
// receives {type:'drop', paths:[...]} when the OS passes paths (Open with /
// drag onto the icon, handled by server.js via the 'open-paths' SSE event).
const dragDropCallbacks = new Set();

window.backendBridge = {
  newFolderNum: () => backendCommand('newFolderNum'),
  runFFmpeg: (folderID, command) => backendCommand('runFFmpeg', { folderID, command }),
  addJob: (table) => backendCommand('addJob', { table }),
  getJobs: () => backendCommand('getJobs'),
  pauseJob: (jobId) => backendCommand('pauseJob', { jobId }),
  resumeJob: (jobId) => backendCommand('resumeJob', { jobId }),
  cancelJob: (jobId) => backendCommand('cancelJob', { jobId }),
  getVideoInfo: (videoPath) => backendCommand('getVideoInfo', { videoPath }),
  getStreamId: (videoPath) => backendCommand('getStreamId', { videoPath }),
  pauseStream: (streamId) => backendCommand('pauseStream', { streamId }),
  resumeStream: (streamId) => backendCommand('resumeStream', { streamId }),
  generateCompressionFFmpegCommands: (videoInfo, userSettings) =>
    backendCommand('generateCompressionFFmpegCommands', { videoInfo, userSettings }),
  moveProcessedVideos: (videoPaths, outputFolder) => backendCommand('moveProcessedVideos', { videoPaths, outputFolder }),
  copyFile: (filePath) => backendCommand('copyFile', { filePath }),
  getDownloadsDir: () => backendCommand('getDownloadsDir'),
  openFolder: (folderPath) => backendCommand('openFolder', { folderPath }),
  saveFile: (fileName, extensions) => SAVE_FILE(fileName, extensions),
  openFile: (type, multiple) => OPEN_FILE(type, multiple),
  openDirectory: () => OPEN_DIRECTORY(),
  localPathToUrl: (path) => LOCAL_PATH_TO_URL(path),
  onDragDrop: (callback) => { dragDropCallbacks.add(callback); },
  offDragDrop: () => { dragDropCallbacks.clear(); },
  readClipboard: () => READ_CLIPBOARD(),
  diagnostics: () => backendCommand('app_diagnostics'),
  toolsStatus: () => backendCommand('toolsStatus'),
  startToolsDownload: () => backendCommand('startToolsDownload'),
};

// --- Backend events over SSE ------------------------------------------------
const eventCallbacks = new Map(); // action -> Set<callback>
function onEvent(action, callback) {
  if (!eventCallbacks.has(action)) eventCallbacks.set(action, new Set());
  eventCallbacks.get(action).add(callback);
  return () => eventCallbacks.get(action)?.delete(callback);
}

const es = new EventSource('/api/events');
es.onmessage = (ev) => {
  let parsed;
  try { parsed = JSON.parse(ev.data); } catch { return; }
  const d = parsed?.data;
  if (!d) return;
  const set = eventCallbacks.get(d.action);
  if (set) for (const cb of set) cb(d.message);

  if (d.action === 'navigate') {
    console.log('[navigate]', d.message);
    window.location.href = d.message;
  }
  if (d.action === 'ping') {
    const confirmationId = d.message?.id;
    if (confirmationId !== undefined) {
      backendCommand('pong', { confirmationId }).catch((err) => console.error('[pong error]', err));
    }
  }
  if (d.action === 'open-paths') {
    for (const cb of dragDropCallbacks) cb({ type: 'drop', paths: d.message });
  }
};

const _ffmpegProgressCallbacks = new Map();

window.backendReceiver = {
  onProgress: (callback) => onEvent('download-progress', callback),
  onDownloadError: (callback) => onEvent('download-error', callback),
  onFFmpegProgress: (folderID, callback) => {
    _ffmpegProgressCallbacks.set(folderID, callback);
    onEvent('ffmpeg-progress', (msg) => {
      if (msg?.folderID === folderID && _ffmpegProgressCallbacks.has(folderID)) {
        _ffmpegProgressCallbacks.get(folderID)(msg);
      }
    });
    return () => _ffmpegProgressCallbacks.delete(folderID);
  },
};

// Backend startup (equivalent to invoke('start_backend_once'))
logNow('BOOT', 'Requesting backend startup');
backendCommand('start_backend_once')
  .then((res) => console.log('[start-all]', res))
  .catch((err) => console.error('[start-all error]', err));

// If the external tools are not installed yet, every page (opened now or
// while the download is running) goes to the download screen. The backend
// also broadcasts a 'navigate' when it finishes; this covers a tab that
// connected after that broadcast.
backendCommand('toolsStatus')
  .then((s) => {
    if (s && !s.ready && !window.location.pathname.startsWith('/downloading')) {
      window.location.href = '/downloading.html';
    }
  })
  .catch(() => { /* the backend will handle the navigation */ });

backendCommand('app_diagnostics')
  .then((diag) => console.log('[diagnostics]', diag))
  .catch((err) => console.error('[diagnostics error]', err));

// If the app was opened with a path argument (Open with / drag onto the icon)
const openParam = new URLSearchParams(window.location.search).get('open');
if (openParam) {
  for (const cb of dragDropCallbacks) cb({ type: 'drop', paths: [openParam] });
}

window.addEventListener('unload', () => {
  if (window.mySocket) window.mySocket.close();
});
