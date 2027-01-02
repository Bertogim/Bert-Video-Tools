/**
 * Custom HTML5 Video Player backed by the Node.js FFmpeg streaming server.
 * Handles seek, play/pause, volume, fullscreen, and stable layout.
 */

export class VideoStreamClient {
  constructor(videoElement) {
    this.video = videoElement;
    this.streamId = null;
    this.baseUrl = null;
    this.videoPath = null;

    this.duration = 0;
    this.virtualStartTime = 0;
    this.isSeekingInternal = false;
    this.aspectRatio = 16 / 9; // default, replaced after probe

    this.container = null;
    this.playBtn = null;
    this.timeDisplay = null;
    this.progressBarContainer = null;
    this.progressBarPlayed = null;
    this.progressBarHandle = null;
    this.hoverTimeDisplay = null;
    this.volumeBtn = null;
    this.volumeSlider = null;
    this.fullscreenBtn = null;
    this.hideTimeout = null;
    this.isDraggingSeek = false;
    this.seekLoading = false;
    // Set only when the pause was user-initiated: video.load() fires a pause
    // event asynchronously (after the isSeekingInternal guard was already
    // cleared), and forwarding that to the server sent a real SIGSTOP to the
    // freshly spawned ffmpeg, freezing playback right after the burst.
    this._pauseIntent = false;
    // Stall watchdog state (see _startWatchdog).
    this._lastWatchTime = 0;
    this._stallTicks = 0;
    this._stallKicks = 0;

    this._initStyles();
    this._buildControls();
    this._bindVideoEvents();
    this._startWatchdog();
  }

  // ──────────────────────────────────────────────────────────────
  // SVG ICONS (no emoji)
  // ──────────────────────────────────────────────────────────────
  static SVG = {
    play: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6zm8-14v14h4V5z"/></svg>`,
    volumeHigh: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77 0-4.28-2.99-7.86-7-8.77z"/></svg>`,
    volumeMute: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06A8.99 8.99 0 0 0 17.73 18L19 19.27 20.27 18 5.27 3 4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>`,
    fullscreenEnter: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>`,
    fullscreenExit: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>`,
  };

  // ──────────────────────────────────────────────────────────────
  // STYLE INJECTION
  // ──────────────────────────────────────────────────────────────
  _initStyles() {
    // Styles are imported statically above (bundled by Vite).
  }

  // ──────────────────────────────────────────────────────────────
  // BUILD DOM
  // ──────────────────────────────────────────────────────────────
  _buildControls() {
    this.video.removeAttribute('controls');

    // Wrap video element
    const wrap = document.createElement('div');
    wrap.className = 'cvp-wrap';
    // Default 16:9 until we know real dimensions
    wrap.style.aspectRatio = '16 / 9';
    this.video.parentNode.insertBefore(wrap, this.video);
    wrap.appendChild(this.video);
    this.container = wrap;

    // Seeking spinner
    const spinner = document.createElement('div');
    spinner.className = 'cvp-spinner';
    wrap.appendChild(spinner);
    this.spinner = spinner;

    // Controls HTML
    const ctrl = document.createElement('div');
    ctrl.className = 'cvp-controls';
    ctrl.innerHTML = `
      <div class="cvp-progress">
        <div class="cvp-played"></div>
        <div class="cvp-handle"></div>
        <div class="cvp-hover-time">00:00</div>
      </div>
      <div class="cvp-row">
        <div class="cvp-left">
          <button class="cvp-play-btn">${VideoStreamClient.SVG.play}</button>
          <button class="cvp-seek-btn" data-seek="-30">-30s</button>
          <button class="cvp-seek-btn" data-seek="-5">-5s</button>
          <button class="cvp-seek-btn" data-seek="5">+5s</button>
          <button class="cvp-seek-btn" data-seek="30">+30s</button>
          <span class="cvp-time">00:00 / 00:00</span>
        </div>
        <div class="cvp-right">
          <div class="cvp-vol-group">
            <button class="cvp-vol-btn">${VideoStreamClient.SVG.volumeHigh}</button>
            <input type="range" class="cvp-vol-slider" min="0" max="1" step="0.05" value="1">
          </div>
          <button class="cvp-fs-btn">${VideoStreamClient.SVG.fullscreenEnter}</button>
        </div>
      </div>
    `;
    wrap.appendChild(ctrl);

    // References
    this.playBtn = ctrl.querySelector('.cvp-play-btn');
    this.timeDisplay = ctrl.querySelector('.cvp-time');
    this.progressBarContainer = ctrl.querySelector('.cvp-progress');
    this.progressBarPlayed = ctrl.querySelector('.cvp-played');
    this.progressBarHandle = ctrl.querySelector('.cvp-handle');
    this.hoverTimeDisplay = ctrl.querySelector('.cvp-hover-time');
    this.volumeBtn = ctrl.querySelector('.cvp-vol-btn');
    this.volumeSlider = ctrl.querySelector('.cvp-vol-slider');
    this.fullscreenBtn = ctrl.querySelector('.cvp-fs-btn');

    // ── Control Events ────────────────────────────────────────────
    this.playBtn.addEventListener('click', () => this._togglePlay());
    this.volumeBtn.addEventListener('click', () => this._toggleMute());
    this.volumeSlider.addEventListener('input', e => this._setVolume(parseFloat(e.target.value)));
    this.fullscreenBtn.addEventListener('click', () => this._toggleFullscreen());

    ctrl.querySelectorAll('.cvp-seek-btn').forEach(btn =>
      btn.addEventListener('click', () =>
        this.seekRelative(parseFloat(btn.dataset.seek))
      )
    );

    // ── Timeline Seek (fire only on mouseup to avoid spamming) ───
    let dragActive = false;
    let pendingSeekTime = null;

    const calcTime = (clientX) => {
      const r = this.progressBarContainer.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      return pct * this.duration;
    };

    const updateHoverTime = (clientX) => {
      if (!this.duration) return;
      const hoveredTime = calcTime(clientX);
      this.hoverTimeDisplay.textContent = this._fmt(hoveredTime);
      this.hoverTimeDisplay.style.left = `${((hoveredTime / this.duration) * 100).toFixed(2)}%`;
      this.progressBarContainer.classList.add('cvp-hovering');
    };

    this.progressBarContainer.addEventListener('mouseenter', e => updateHoverTime(e.clientX));
    this.progressBarContainer.addEventListener('mousemove', e => updateHoverTime(e.clientX));
    this.progressBarContainer.addEventListener('mouseleave', () => {
      this.progressBarContainer.classList.remove('cvp-hovering');
      this.progressBarContainer.classList.remove('cvp-dragging');
    });

    this.progressBarContainer.addEventListener('mousedown', e => {
      dragActive = true;
      this.isDraggingSeek = true;
      this.progressBarContainer.classList.add('cvp-dragging');
      pendingSeekTime = calcTime(e.clientX);
      this._updateProgressUI(pendingSeekTime);
      e.preventDefault();
    });

    document.addEventListener('mousemove', e => {
      if (!dragActive) return;
      pendingSeekTime = calcTime(e.clientX);
      this._updateProgressUI(pendingSeekTime);
      updateHoverTime(e.clientX);
    });

    document.addEventListener('mouseup', async e => {
      if (!dragActive) return;
      dragActive = false;
      this.isDraggingSeek = false;
      this.progressBarContainer.classList.remove('cvp-dragging');
      pendingSeekTime = calcTime(e.clientX);
      await this.seekTo(pendingSeekTime);
    });

    // ── Auto-hide ────────────────────────────────────────────────
    const showCtrl = () => {
      wrap.classList.add('cvp-show');
      clearTimeout(this.hideTimeout);
      this.hideTimeout = setTimeout(() => wrap.classList.remove('cvp-show'), 2800);
    };
    wrap.addEventListener('mousemove', showCtrl);
    wrap.addEventListener('click', showCtrl);
    wrap.addEventListener('click', (e) => {
      if (this.isDraggingSeek) return;
      const clickedControl = e.target.closest('.cvp-controls');
      const clickedButton = e.target.closest('button');
      const clickedInput = e.target.closest('input');
      const clickedProgress = e.target.closest('.cvp-progress');
      if (clickedControl || clickedButton || clickedInput || clickedProgress) return;
      this._togglePlay();
    });

    // ── Fullscreen icon swap + inline aspect-ratio fix ───────────
    // The inline style="aspect-ratio" overrides the :fullscreen CSS rule,
    // so we must remove it in JS when entering fullscreen and restore on exit.
    const handleFSChange = () => {
      const inFS = !!(document.fullscreenElement || document.webkitFullscreenElement);
      this.fullscreenBtn.innerHTML = inFS
        ? VideoStreamClient.SVG.fullscreenExit
        : VideoStreamClient.SVG.fullscreenEnter;
      if (inFS) {
        // Remove inline aspect-ratio so fullscreen CSS takes over
        this._savedAspectRatio = this.container.style.aspectRatio;
        this.container.style.aspectRatio = '';
        this.container.style.width = '100vw';
        this.container.style.height = '100vh';
      } else {
        // Restore
        this.container.style.aspectRatio = this._savedAspectRatio || '';
        this.container.style.width = '';
        this.container.style.height = '';
      }
    };
    document.addEventListener('fullscreenchange', handleFSChange);
    document.addEventListener('webkitfullscreenchange', handleFSChange);
  }

  // ──────────────────────────────────────────────────────────────
  // NATIVE VIDEO EVENTS
  // ──────────────────────────────────────────────────────────────
  _bindVideoEvents() {
    // Diagnostics: if the CSP blocks http://localhost:PORT the media error is
    // generic, so the requested URL and the error code are logged.
    this.video.addEventListener('error', () => {
      const mediaError = this.video.error;
      console.error('[StreamClient] Playback error', {
        src: this.video.currentSrc || this.video.src,
        code: mediaError?.code,
        message: mediaError?.message,
        networkState: this.video.networkState,
        readyState: this.video.readyState,
      });
    });

    this.video.addEventListener('pause', async () => {
      this.playBtn.innerHTML = VideoStreamClient.SVG.play;
      // Forward only user-initiated pauses: the pause event fired by
      // video.load()/seek() arrives asynchronously with no user intent
      // behind it, and a SIGSTOP on the fresh producer froze the stream.
      if (!this._pauseIntent || this.isSeekingInternal || !this.streamId) {
        this._pauseIntent = false;
        return;
      }
      this._pauseIntent = false;
      try { await window.backendBridge.pauseStream(this.streamId); } catch (_) { }
    });

    this.video.addEventListener('play', async () => {
      this.playBtn.innerHTML = VideoStreamClient.SVG.pause;
      if (this.isSeekingInternal || !this.streamId) return;
      try { await window.backendBridge.resumeStream(this.streamId); } catch (_) { }
    });

    this.video.addEventListener('timeupdate', () => {
      if (this.isSeekingInternal) return;
      this._updateProgressUI(this.virtualStartTime + this.video.currentTime);
    });

    this.video.addEventListener('waiting', () => {
      if (this.seekLoading) this._setLoadingState(true);
    });
    this.video.addEventListener('canplay', () => this._setLoadingState(false));
    this.video.addEventListener('playing', () => this._setLoadingState(false));
    this.video.addEventListener('seeked', () => this._setLoadingState(false));
    this.video.addEventListener('loadeddata', () => this._setLoadingState(false));
  }

  // ──────────────────────────────────────────────────────────────
  // STALL WATCHDOG
  // ──────────────────────────────────────────────────────────────
  // Self-healing for a frozen stream: if the element is supposed to be
  // playing but time does not advance, first try resumeStream (a SIGSTOP
  // that never got its SIGCONT), then escalate to a respawn at the current
  // position (fresh ffmpeg). Bounded so a genuinely dead session cannot
  // loop forever.
  _startWatchdog() {
    const TICK_MS = 2000;      // sampling period
    const RESUME_AFTER = 3;    // ticks without progress before a resume kick
    const RESPAWN_AFTER = 6;   // ticks without progress before a respawn
    const MAX_KICKS = 5;       // total self-heal attempts per playing period

    this._lastWatchTime = 0;
    this._stallTicks = 0;
    this._stallKicks = 0;

    setInterval(() => {
      if (!this.streamId || this.isSeekingInternal || this.seekLoading) return;
      if (this.video.paused || this.video.ended) {
        // Paused by the user (or finished): reset the counters, nothing to heal.
        this._stallTicks = 0;
        this._stallKicks = 0;
        this._lastWatchTime = this.video.currentTime;
        return;
      }
      if (this.video.readyState < 2) return; // still buffering from a fresh start

      const t = this.video.currentTime;
      if (t !== this._lastWatchTime) {
        this._lastWatchTime = t;
        this._stallTicks = 0;
        return;
      }

      this._stallTicks += 1;
      if (this._stallTicks < RESUME_AFTER) return;
      if (this._stallKicks >= MAX_KICKS) return;

      if (this._stallTicks >= RESPAWN_AFTER) {
        // resumeStream did not help: respawn the producer at this position.
        this._stallKicks += 1;
        this._stallTicks = 0;
        console.warn(`[StreamClient] Stall persists after resume; respawning at ${t.toFixed(2)}s`);
        this.seekTo(this.virtualStartTime + t);
      } else {
        // Probably a suspended producer: ask the server for a SIGCONT.
        this._stallTicks = 0;
        this._stallKicks += 1;
        console.warn(`[StreamClient] Stall detected (no progress while playing); sending resumeStream`);
        window.backendBridge.resumeStream(this.streamId).catch(() => { });
      }
    }, TICK_MS);
  }

  // ──────────────────────────────────────────────────────────────
  // PUBLIC: loadVideo
  // ──────────────────────────────────────────────────────────────
  async loadVideo(videoPath) {
    this.videoPath = videoPath;
    try {
      const result = await window.backendBridge.getStreamId(videoPath);
      this.streamId = result.streamId;
      this.baseUrl = result.url;
      this.duration = result.videoInfo?.duration || 0;
      this.virtualStartTime = 0;

      // Fix aspect ratio from real video dimensions to lock container height
      if (result.videoInfo?.width && result.videoInfo?.height) {
        this.aspectRatio = result.videoInfo.width / result.videoInfo.height;
        this.container.style.aspectRatio = `${result.videoInfo.width} / ${result.videoInfo.height}`;
      }

      console.log(`[StreamClient] Session ${this.streamId} | duration ${this.duration}s`);
      console.log(`[StreamClient] Stream URL: ${this.baseUrl}`);

      this.isSeekingInternal = true;
      this.seekLoading = false;
      this._setLoadingState(false);
      this.video.src = this.baseUrl;
      this.video.load();

      //try { await this.video.play(); } catch (_) { }
      this.isSeekingInternal = false;

      this._updateProgressUI(0);
      this._setLoadingState(false);
    } catch (err) {
      console.error('[StreamClient] Error loading video:', err);
      this.isSeekingInternal = false;
    }
  }

  // ──────────────────────────────────────────────────────────────
  // SEEK
  // ──────────────────────────────────────────────────────────────
  async seekRelative(offsetSeconds) {
    const current = this.virtualStartTime + this.video.currentTime;
    const target = Math.max(0, Math.min(this.duration, current + offsetSeconds));
    await this.seekTo(target);
  }

  async seekTo(timeSeconds) {
    if (!this.streamId || !this.baseUrl) return;
    const clamped = Math.max(0, Math.min(this.duration, timeSeconds));
    console.log(`[StreamClient] Seeking to ${clamped.toFixed(2)}s`);

    // Show spinner only for explicit seeks
    this.seekLoading = true;
    this._setLoadingState(true, true);
    this.isSeekingInternal = true;
    this.virtualStartTime = clamped;
    this._updateProgressUI(clamped);

    // Restart FFmpeg stream at new timestamp
    const wasPlaying = !this.video.paused && !this.video.ended;
    this.video.src = `${this.baseUrl}&start=${clamped}`;
    this.video.load();

    // video.load() emits an asynchronous pause event; do NOT mirror it to the
    // server (the _pauseIntent guard discards it). Just restore playback.
    if (wasPlaying) {
      const p = this.video.play();
      if (p && p.catch) p.catch(() => { });
    }

    this.isSeekingInternal = false;
    this.seekLoading = false;
    this._setLoadingState(false);
  }

  // ──────────────────────────────────────────────────────────────
  // CONTROLS HELPERS
  // ──────────────────────────────────────────────────────────────
  _togglePlay() {
    if (this.video.paused) {
      const p = this.video.play();
      if (p && p.catch) p.catch(() => { });
    } else {
      this._pauseIntent = true; // user-initiated: forward to the server
      this.video.pause();
    }
  }

  _toggleMute() {
    this.video.muted = !this.video.muted;
    this._syncVolumeUI();
  }

  _setVolume(val) {
    this.video.volume = val;
    this.video.muted = val === 0;
    this._syncVolumeUI();
  }

  _syncVolumeUI() {
    const muted = this.video.muted || this.video.volume === 0;
    this.volumeBtn.innerHTML = muted
      ? VideoStreamClient.SVG.volumeMute
      : VideoStreamClient.SVG.volumeHigh;
    this.volumeSlider.value = muted ? 0 : this.video.volume;
  }

  _toggleFullscreen() {
    if (!document.fullscreenElement) {
      this.container.requestFullscreen().catch(e =>
        console.error('[StreamClient] Fullscreen error:', e)
      );
    } else {
      document.exitFullscreen();
    }
  }

  // ──────────────────────────────────────────────────────────────
  // UI
  // ──────────────────────────────────────────────────────────────
  _setLoadingState(isLoading, force = false) {
    if (!this.spinner) return;
    if (force || this.seekLoading) {
      this.spinner.classList.toggle('cvp-active', isLoading);
    } else {
      this.spinner.classList.remove('cvp-active');
    }
  }

  _updateProgressUI(currentTime) {
    const pct = this.duration > 0 ? (currentTime / this.duration) * 100 : 0;
    this.progressBarPlayed.style.width = `${pct}%`;
    this.progressBarHandle.style.left = `${pct}%`;
    this.timeDisplay.textContent =
      `${this._fmt(currentTime)} / ${this._fmt(this.duration)}`;
  }

  _fmt(s) {
    if (!isFinite(s) || s < 0) s = 0;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const p = n => String(n).padStart(2, '0');
    return h > 0 ? `${p(h)}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
  }
}
