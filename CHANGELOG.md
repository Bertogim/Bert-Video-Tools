# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/). Every release is published
with binaries built by GitHub Actions (see the release footer).

## [0.1.5] - 2027-01-02

### Fixed
- **Windows file picker opened behind the browser, unfocused** (and could
  hang). A dialog spawned by a background server process is denied
  foreground activation on Windows, so the picker appeared behind Firefox
  and could never take focus. The pick script now presses `Alt`
  (`keybd_event`) right before `ShowDialog` to grant foreground activation,
  and the watcher calls `SetForegroundWindow` on the dialog's first tick.
  Validated on a debloated Windows 10 VM: the dialog now opens in front,
  focused.
- **Ghost dialog flash at launch**: the startup probe that detected a broken
  modern dialog (and the legacy `comdlg32` fallback it selected) are gone
  entirely — nothing opens or closes on screen when the app starts.
- **Compressor preview failed with a generic error** on Windows: the
  downloaded ffmpeg build (gyan "essentials") does not include the
  `libsvtav1` encoder, so SVT-AV1 previews died with
  `Unknown encoder 'libsvtav1'`. The Windows download now uses the BtbN
  win64 GPL build, which ships the full codec set (`libsvtav1`, `libaom`,
  `libx265`, ...). It stays a `.zip` because Windows `tar.exe` cannot
  extract 7z.
- **FFmpeg failures hid their cause**: the command runner reported
  `error.message` of a plain rejection object (always `undefined`), so the
  frontend only showed "FFmpeg failed". The real error message, output and
  command now reach the frontend and are shown in the alert.
- **`ReferenceError: unlistenFn is not defined`** in the compressor preview
  error path (the listener cleanup referenced a variable that never
  existed); the failure alert now also includes the actual ffmpeg error.

## [0.1.4] - 2027-01-02

### Fixed
- **Windows file picker could hang forever and never open a dialog.** On
  some Windows installs (seen on a debloated Windows 10) the modern Vista
  file dialog fails non-deterministically: its `#32770` window is created
  and then destroyed while `ShowDialog` hangs windowless, or no window
  ever appears, and the app waits forever. The picker now watches the
  dialog from inside the helper process with a threadpool timer (immune to
  the hung UI thread), reports the window appearing and dying, and when a
  modern dialog proves broken at runtime the pick is retried once with the
  legacy `comdlg32` dialog — which stays in use for the whole session. A
  tightened startup probe (two ticks, so self-destroying dialogs no longer
  read as healthy) picks the dialog style up front.
- **Crash when starting a compression job on a fresh install**: several
  modules each built their own storage instance for the same file, so one
  module read an empty cache for a key another had just initialized
  (`OutputFolderNum.toString()` on undefined). Storage is now one shared
  instance per file, and the compressor guards the value too.
- **Job queue entries stayed in `processing` forever** (zombie jobs): the
  queue loop never advanced past the first command. Jobs now progress
  through their commands, end as `completed`/`failed`, and jobs left in
  `processing` by a previous run are marked `failed` at startup instead of
  silently re-encoding everything again. The queue file is only rewritten
  when something actually changed.
- **Preview stream froze on slow viewers**: the "all viewers stalled"
  check paused production *before* delivering the chunk, punching a hole
  in the fragmented MP4 that killed playback with a media error. The chunk
  is always delivered first; production pauses only after.
- **Frontend logger could recurse into itself** through its own console
  hook: the original console functions are now captured before the hook is
  installed, and the log sink gets a few chances before being given up on.
- **`ReferenceError` on every page load** in the standalone build: the
  header's update check called a Tauri updater API that does not exist
  here; it now bails out quietly.
- **mkvmerge download failed on Windows**: the release ships as `.7z`,
  which Windows `tar.exe` cannot extract ("LZMA codec is unsupported");
  the `.zip` release is downloaded instead.
- **Videos without duration metadata** (OBS stream captures, interrupted
  recordings) got zero duration and nonsense bitrates: the real duration
  is now scanned from the video packets (which also yields the frame
  count), the bitrate is recomputed from it, and `"N/A"` probe values no
  longer poison the parsing with `NaN`.
- **No console window flashes on Windows**: the exe is patched to the GUI
  subsystem and every spawned tool (ffmpeg, ffprobe, tar, powershell) runs
  with `windowsHide`. When there is no console the backend mirrors its log
  to `appDataDir/app-log.txt`, and every `/api/cmd` request is logged with
  its origin so mystery commands can be traced.

### Added
- **Compressor: "No audio" option** (advanced audio quality dropdown): the
  audio track is dropped and the video keeps the whole bitrate budget.
- **Tiny-budget compression that actually hits the target size**: video
  and audio bitrates are passed to ffmpeg as exact bps figures (no kbps
  rounding, which at tiny targets cost double-digit percentages of the
  budget); when the audio demand does not fit, the track is first degraded
  to the calibrated intelligibility floor (~4 kbps, measured against a
  real 18-hour reference encode) and only dropped if even that does not
  fit; the video floor drops accordingly (2 kbps with audio, 1 kbps
  without).
- **Automatic long GOP for tiny video bitrates**: below ~100 kbps the
  keyframe interval is stretched to ~90 s (measured: the default GOP
  burned ~45% of the video budget on keyframes at 240p; a 90 s GOP cuts
  that to ~6% while keeping seeks usable).
- The compressor summary now shows decimal kbps where the exact figure
  matters and says "No audio" when the track was dropped, instead of a
  fake 0 kbps.
- The file picker shows "Opening file dialog…" immediately on click,
  before the helper process has spawned the native dialog.

### Changed
- Header hugs the content (vertical padding removed).


### Fixed
- **Preview streaming no longer cuts off after a few seconds**: the encoder
  used to stall once the initial read burst was consumed and pause/resume
  could not recover it. The stream client now has a watchdog that detects a
  stalled feed, kicks the backend and respawns the encoder if needed, and the
  backend pauses production only while its pause is intentional (a paused
  player no longer looks like a dead viewer).
- **Audio/video desync in the preview**: the encoder now resamples the audio
  timeline continuously (`aresample=async=1:first_pts=0`), so audio no longer
  drifts against video on long previews.
- **Leaked/parallel ffmpeg encoders**: requesting a new start point on the
  same video now reliably kills the previous encoder (the comparison that
  decided this compared the wrong objects, leaving old ffmpeg processes
  running and exhausting NVENC sessions — the source of the sporadic
  `OpenEncodeSessionEx failed: incompatible client key` errors).
- Concurrent stream requests for the same video are serialized with a spawn
  lock: the second request now waits and reuses the already-started encoder
  instead of spawning a duplicate.
- Sessions of a video are only released when nobody is watching them.
- Speed slider: the handle no longer renders twice (native thumb hidden and
  replaced by a JS-positioned one) and snapping works from the keyboard too.

### Changed
- **Higher preview quality** (streaming is never stored to disk, so quality
  wins over bitrate): `libx264` now uses `-preset veryfast -crf 19`,
  `h264_nvenc` uses `-preset p5 -cq 19`, `h264_amf` runs in quality mode, and
  audio is encoded at 320 kbps.
- **Compressor UI polish**: redesigned processing-speed slider with live
  gradient, custom dropdowns (including the new **Audio: Original** option,
  which copies the source audio codec when the container supports it and
  re-encodes otherwise), the "Original" audio bitrate is now **measured from
  the real file** (packet sampling with ffprobe) instead of showing `N/A`,
  fixed the double-pass dropdown and the preview-all click target, and
  unified the palette of cards/controls.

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
