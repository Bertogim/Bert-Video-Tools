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

    // The native dialog can take a moment to appear (spawning the helper
    // process on Windows). Show it immediately so the click never feels dead.
    if (filenameElement) {
      filenameElement.textContent = 'Opening file dialog…';
    }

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


  if (window.backendBridge?.onDragDrop) {
    window.backendBridge.onDragDrop(handleDragDrop);
  }

  // When a file is dropped anywhere on the page (the browser gives no path),
  // show the notice with the OS alternatives.
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => {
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
