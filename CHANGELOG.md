# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/). Every release is published
with binaries built by GitHub Actions (see the release footer).

## [0.1.2] - 2027-01-01

### Added
- **Tool download actually works now**: the external tools (ffmpeg, ffprobe,
  yt-dlp, mkvmerge) are downloaded on first use by the backend itself
  (`backend/modules/toolsDownloader.js`), with the same "Downloading
  dependencies" screen and progress bar as the Tauri version. In the Tauri
  build the download lived on the Rust side; this fork had the screen but no
  downloader behind it.
  - Windows: ffmpeg comes from the gyan.dev **zip** build (extracted with the
    system's own `tar.exe`, no external dependencies) and mkvmerge from the
    MKVToolNix 7z; yt-dlp is a direct executable.
  - Linux: static ffmpeg from BtbN (tar.xz, extracted with system `tar`) and
    yt-dlp as a standalone binary.
  - The download screen now reports errors and offers a **Retry** button, and
    any tab opened while the download is running is sent to it and then to the
    main UI automatically.
- A fresh instance **opens the browser by itself**: the first launch used to
  leave only the server and the tray running, and the user had to start the
  program a second time to see the window. New flag `--no-browser` for
  CI/servers.

### Changed
- All releases are now published as **pre-releases** while the standalone
  version matures (`--prerelease` in the release workflow; see `AGENTS.md`).

## [0.1.1] - 2026-12-22

### Added
- **Single executable** for Linux and Windows (embedded Node, nothing to
  install): double-click and it works. The frontend, assets and icon live
  inside the binary; ffmpeg/ffprobe/yt-dlp are downloaded separately on first
  use.
- System tray in **pure Node**, cross-platform:
  - Linux: `StatusNotifierItem` + `com.canonical.dbusmenu` over D-Bus
    (`dbus-next`), with the icon via `IconPixmap` (PNG → ARGB). No Python, no
    AppIndicator, no desktop dependencies.
  - Windows: `NotifyIcon` (WinForms) via embedded PowerShell.
  - If the tray fails, the app stays alive (the failure doesn't take it down).
- Linux installer (`install.sh`): system Node + deps + menu entry + wrapper in
  `~/.local/bin` for "Open with".
- Windows portable build (`build-win.mjs`): ZIP with a native ~20 KB launcher
  that looks for Node (bundled portable, PATH or official installer).

### Fixed
- Tray context menu on Linux (Cinnamon/MATE and xapp derivatives):
  `GetGroupProperties` returned a wrongly wrapped tree and the watcher rendered
  it empty. Items are now listed and respond ("Open", "Quit" verified).
- First launch: the data folder didn't exist when modules saved settings before
  the server created it (the first save used to fail).
- `__dirname` lost in `server.js` after modularization: `node server.js`
  wouldn't start in development (the packaged executable did).

### Changed
- Frontend 100% plain JS: no Vite, no build, no `public/` folder — the `.js`
  files live in `frontend/UtilJS/` and are served as-is. Edit and reload.
- Removed `scripts/` (Python tray and friends): nothing at runtime depends on
  Python anymore.
- Streaming: the live ffmpeg is reused on reconnections and responds 200
  chunked without fake ranges; initial read burst
  (`-readrate_initial_burst 5`) so the video starts instantly.
- File picker without a path box: Ctrl+V, argv and "Open with".
- Minimal dependencies: only `dbus-next` and `pngjs` (plus `esbuild`/`postject`
  as build devDependencies).

## [0.1.0] - 2026-12-21

- First standalone Node.js version (no Tauri): server on `127.0.0.1`, system
  tray, player with range streaming, compression queues and yt-dlp downloads.
