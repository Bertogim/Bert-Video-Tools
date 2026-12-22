import { VideoStreamClient } from './video-stream-client.js';

const VIDEO_EXTENSIONS = [
  'mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'mpg', 'mpeg', 'm4v', '3gp', '3g2', 'ts', 'mts', 'm2ts', 'asf',
  'f4v', 'mxf', 'ogv', 'ogm', 'vob', 'dv', 'avif', 'gxf', 'nut', 'ismv', 'ps', 'y4m', 'm2t'
];

function isVideoPath(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.toLowerCase();
  return VIDEO_EXTENSIONS.some(ext => normalized.endsWith(`.${ext}`));
}

function getFileNameFromPath(filePath) {
  const parts = String(filePath).split(/[\\/]/);
  return parts.pop() || filePath;
}

function ensureDropOverlay() {
  if (document.getElementById('dropOverlay')) return document.getElementById('dropOverlay');

  const overlay = document.createElement('div');
  overlay.id = 'dropOverlay';
  overlay.innerHTML = `
    <div class="drop-content">
      <div class="drop-icon">📁</div>
      <div class="drop-text">Drop video file here</div>
      <div class="drop-subtext">Release to load video</div>
    </div>
  `;
  overlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: linear-gradient(135deg, rgba(40, 167, 69, 0.7) 0%, rgba(40, 167, 69, 0.3) 100%);
    border: 4px dashed #28a745;
    display: none;
    z-index: 9999;
    justify-content: center;
    align-items: center;
    backdrop-filter: blur(5px);
    animation: slideIn 0.3s ease-out;
  `;

  const style = document.createElement('style');
  style.textContent = `
    @keyframes slideIn {
      from { opacity: 0; transform: scale(0.95); }
      to { opacity: 1; transform: scale(1); }
    }
    @keyframes bounce {
      0%, 100% { transform: translateY(0); }
      50% { transform: translateY(-10px); }
    }
    #dropOverlay { display: flex !important; }
    .drop-content { text-align: center; color: white; text-shadow: 2px 2px 8px rgba(0, 0, 0, 0.5); }
    .drop-icon { font-size: 80px; margin-bottom: 20px; animation: bounce 0.6s infinite; }
    .drop-text { font-size: 28px; font-weight: bold; margin-bottom: 10px; letter-spacing: 1px; }
    .drop-subtext { font-size: 16px; opacity: 0.9; font-weight: 500; }
  `;

  document.head.appendChild(style);
  document.body.appendChild(overlay);
  return overlay;
}

function removeDropOverlay() {
  const overlay = document.getElementById('dropOverlay');
  overlay?.remove();
}


// --- Caja de texto para pegar o soltar la ruta del video -------------------
// En navegador no se puede obtener la ruta absoluta de un archivo soltado,
// pero si se suelta encima de una caja de texto (o se pega con Ctrl+V) a
// veces llega la ruta como texto. Si no, avisamos segun el SO.
function osHint() {
  const ua = navigator.userAgent;
  if (ua.includes('Win')) {
    return 'En Windows: arrastra el video encima del icono del escritorio, o clic derecho sobre el video > Abrir con > Bert Video Tools (o Shift+clic derecho > Copiar como ruta y pega aqui con Ctrl+V).';
  }
  if (ua.includes('Linux')) {
    return 'En Linux: clic derecho sobre el video > Abrir con > Bert Video Tools, o haz Ctrl+C sobre el archivo en el explorador y pega aqui la ruta con Ctrl+V.';
  }
  return 'Arrastra el video encima del icono del escritorio, o usa Abrir con, o pega aqui la ruta con Ctrl+V.';
}

function ensurePathBox(container) {
  if (document.getElementById('videoPathBox')) return document.getElementById('videoPathBox');
  const box = document.createElement('div');
  box.id = 'videoPathBox';
  box.style.cssText = 'margin:12px auto; max-width:520px; text-align:center;';
  box.innerHTML = `
    <input id="videoPathInput" type="text" placeholder="Pega aqui la ruta del video (Ctrl+V) o sueltala encima"
      style="width:100%; padding:8px; border-radius:6px; border:1px solid #555; background:#1c1c1c; color:#eee;" />
    <div id="videoPathHint" style="display:none; margin-top:6px; font-size:13px; color:#f0ad4e;"></div>
  `;
  (container || document.body).appendChild(box);

  const input = box.querySelector('#videoPathInput');
  const hint = box.querySelector('#videoPathHint');

  const tryLoad = (text) => {
    const t = (text || '').trim().replace(/^file:\/\//, '');
    if (t && isVideoPath(t)) {
      hint.style.display = 'none';
      loadVideo(t);
    } else if (t) {
      hint.textContent = osHint();
      hint.style.display = 'block';
    }
  };

  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text');
    if (text) setTimeout(() => tryLoad(text), 0);
  });
  input.addEventListener('dragover', (e) => { e.preventDefault(); });
  input.addEventListener('drop', (e) => {
    e.preventDefault();
    const text = e.dataTransfer?.getData('text') || e.dataTransfer?.getData('text/uri-list');
    if (text) { tryLoad(text); return; }
    // El navegador solo da el File (sin ruta): avisamos
    hint.textContent = osHint();
    hint.style.display = 'block';
  });
  input.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') tryLoad(input.value);
  });
  return box;
}

export function createVideoFilePicker({
  triggerElement,
  videoElement,
  filenameElement,
  onVideoLoaded = null,
  onError = null
} = {}) {
  let client = null;
  let currentFilePath = null;
  let currentVideoInfo = null;

  const updateFilename = (filePath) => {
    if (filenameElement) {
      filenameElement.textContent = getFileNameFromPath(filePath);
    }
  };

  const loadVideo = async (filePath) => {
    if (!filePath) return null;

    try {
      updateFilename(filePath);
      const videoInfo = await window.backendBridge.getVideoInfo(filePath);
      const videoUrl = await window.backendBridge.localPathToUrl(filePath);

      if (!videoInfo || videoInfo.duration <= 0 || videoInfo.size <= 0) {
        throw new Error('Invalid video file');
      }

      if (videoElement) {
        videoElement.style.display = 'block';
        if (!client) {
          client = new VideoStreamClient(videoElement);
        }
        await client.loadVideo(filePath);
      }

      currentFilePath = filePath;
      currentVideoInfo = videoInfo;
      onVideoLoaded?.({ filePath, videoInfo, videoUrl });
      return { filePath, videoInfo, videoUrl };
    } catch (error) {
      console.error('Error loading video:', error);
      if (filenameElement) {
        filenameElement.textContent = 'Error loading file';
      }
      onError?.(error);
      throw error;
    }
  };

  const pickVideoFile = async () => {
    if (!window.backendBridge?.openFile) return null;

    const file = await window.backendBridge.openFile('Video', false);
    if (Array.isArray(file)) return null;
    if (file === null) {
      if (filenameElement) {
        filenameElement.textContent = 'No file selected';
      }
      return null;
    }

    return loadVideo(file);
  };

  const handleDragDrop = (event) => {
    if (event.type === 'over') {
      ensureDropOverlay();
    } else if (event.type === 'drop') {
      removeDropOverlay();
      if (event.paths && event.paths.length > 0) {
        loadVideo(event.paths[0]);
      }
    } else if (event.type === 'cancelled') {
      removeDropOverlay();
    }
  };

  const handleClipboard = async () => {
    try {
      const clipboardContent = await window.backendBridge.readClipboard();
      if (typeof clipboardContent === 'string' && isVideoPath(clipboardContent)) {
        await loadVideo(clipboardContent);
      }
    } catch (error) {
      console.log('Clipboard access not available or no compatible file:', error);
    }
  };

  if (triggerElement) {
    triggerElement.addEventListener('click', pickVideoFile);
  }

  ensurePathBox(triggerElement?.parentElement || document.body);

  if (window.backendBridge?.onDragDrop) {
    window.backendBridge.onDragDrop(handleDragDrop);
  }

  // Si se suelta un archivo en cualquier parte de la pagina (el navegador no
  // da la ruta), mostramos el aviso con las alternativas del SO.
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (e.target && (e.target.id === 'videoPathInput')) return; // ya lo gestiona la caja
    if (e.dataTransfer?.files?.length && !e.dataTransfer.getData('text')) {
      e.preventDefault();
      const hint = document.getElementById('videoPathHint');
      if (hint) { hint.textContent = osHint(); hint.style.display = 'block'; }
    }
  });

  document.addEventListener('keydown', async (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'v') {
      await handleClipboard();
    }
  });

  window.addEventListener('unload', () => {
    if (window.backendBridge?.offDragDrop) {
      window.backendBridge.offDragDrop();
    }
  });

  return {
    loadVideo,
    pickVideoFile,
    getCurrentFilePath: () => currentFilePath,
    getCurrentVideoInfo: () => currentVideoInfo
  };
}
