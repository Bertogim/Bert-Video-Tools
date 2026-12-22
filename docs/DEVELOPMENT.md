# Technical documentation (developers)

> README.md is for users. This is how the app works inside and how to build it.

## Running from source

Requirement: Node.js 18+ (on Windows, 20+ recommended).

```bash
npm install          # only dbus-next + pngjs (+ esbuild/postject as devDeps)
npm start            # node server.js
```

The frontend is **plain JS**: served from `frontend/`, no build, no syncing.
Edit, reload, done.

- Data: `$HOME/.local/share/bertogim-video-tools/Video` (Linux) or
  `%APPDATA%/bertogim-video-tools/Video` (Windows). Can be redirected with
  `HOME` for testing.
- Ports: the app picks the first free port from 25000 to 25100 (remembered in
  `standalone-port.json`) and the stream server uses 3000.
- Single instance with a lock (`standalone.lock`): a second call with a video
  as argument hands it over to the live instance (`--replace` replaces it).

## Structure

```
server.js               HTTP server + static files + tray integration
backend/api.js          command routing from the frontend
backend/modules/        jobs, compressor, ffmpeg utils, storage, tray, variables
frontend/               plain HTML/CSS/JS (UtilJS: bridge, translations, ...)
assets/                 icons (png/ico)
win/                    Windows launcher in C (mingw-w64)
install.sh              optional Linux installer (not needed with the binary)
build-sea.mjs           single-executable (SEA) build
build-win.mjs           Windows portable ZIP build
.github/workflows/      release.yml (release CI)
CHANGELOG.md            notes for each version (the release reads them from here)
```

## System tray (pure Node)

No Python, no AppIndicator:

- **Linux:** registers a `StatusNotifierItem` on
  `org.kde.StatusNotifierWatcher` via `dbus-next`, and the menu is served with
  the `com.canonical.dbusmenu` spec. The icon goes through `IconPixmap` (PNG
  decoded with `pngjs` into 32-bit ARGB rows). A detail that took a while to
  find: in `GetGroupProperties`, dbus-next already wraps the response when
  there is a single output argument — return `ids.map(id => [id, props(id)])`
  directly, without wrapping it again, or the watcher (xapp on Cinnamon/Mint)
  renders an empty tree.
- **Windows:** WinForms `NotifyIcon` started with an embedded PowerShell
  script; uses `-IconPath` with the `.ico` (in SEA mode it is extracted to the
  data folder because WinForms needs the file on disk).
- A tray failure never takes the app down: everything is in try/catch with
  logging.

Minimal runtime dependencies: `dbus-next` and `pngjs`. `sax` is pinned to 1.x
with `overrides` because `dbus-next → xml2js` pulls `sax@2`, which requires
Node 22.

## Single executable (SEA)

`node build-sea.mjs` (Linux) / `node build-sea.mjs --win` (Windows, uses the
system's own `node.exe` as the host) produces `dist/BertVideoTools(.exe)`:

1. Collects `frontend/**` + `assets/**` into a base64 map and temporarily
   regenerates `sea-runtime.cjs` (the committed stub exports
   `{ assets: null }`; it is restored when the build finishes).
2. Packs `server.js` + backend + deps into a single CJS bundle with esbuild's
   JS API (the CLI binaries in `node_modules/.bin` are shell scripts and cannot
   be spawned on Windows): `--external:x11` (optional dependency of
   dbus-next), plus a banner + define that shims `import.meta.url` (it doesn't
   exist in CJS; with an empty `--define` esbuild left it broken). The blob is
   then generated with `--experimental-sea-config` (Node 20+) and injected
   with postject's JS API + fuse
   `NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`.

The default host is the Node running the script itself when it is 20+ (in CI,
the runner's); otherwise `NODE_SEA` or a local working path. ffmpeg/ffprobe/
yt-dlp are NOT embedded: they are downloaded to `appDataDir/tools` on first
use. A ~120 MB binary is almost all Node runtime; the embedded code + assets
are ~1 MB.

## Windows portable ZIP (lightweight alternative)

`node build-win.mjs` compiles `win/launcher.c` with mingw-w64 (a ~20 KB exe
with an embedded icon, no console) that looks for `node.exe` in `runtime/`, on
the PATH or in `C:\Program Files\nodejs`, and launches `node server.js`; it
packages the tree with the official Node into `runtime/` →
`dist/BertVideoTools-windows.zip` (~33 MB).

## Releases (GitHub Actions)

When a `v*` tag is pushed (`.github/workflows/release.yml`):

1. **build-linux** (ubuntu-latest) and **build-windows** (windows-latest):
   `npm ci`, `node build-sea.mjs`, **smoke test on the runner itself** (start
   the binary, check HTTP 200 on `/`, `/assets/icon.png`, `/downloading` and
   shut down with `POST /api/shutdown`), package (tar.gz / zip).
2. **release:** extracts the `## [x.y.z]` section from `CHANGELOG.md` matching
   the tag, adds the SHA-256 of each artifact and a footer with the commit and
   a link to the run, then creates the release with `gh release create` — the
   resulting author is `github-actions[bot]`, making it clear that the
   binaries come out of CI and not from a manual upload.

To publish: push the changes to `main`, then

```bash
git tag -a vX.Y.Z -m "..." && git push origin vX.Y.Z
```

## Internal API (quick reference)

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/info` | GET | version, paths and server status |
| `/api/cmd` | POST | runs a backend command (`addJob`, `getJobs`, `pauseJob`, `resumeJob`, `cancelJob`, `getVideoInfo`, `getStreamId`, `openPaths`, ...) |
| `/api/events` | GET | event stream (SSE) |
| `/api/shutdown` | POST | closes the app |
| `/local/<path>` | GET | serves a local file (range streaming) |

## Development environment notes

- Streaming uses `-readrate 1 -readrate_catchup 1000` in ffmpeg
  **intentionally** (do not remove it) + `-readrate_initial_burst 5` for
  instant start.
- `fs.copyFileSync(host, dist/BertVideoTools)` fails with `ETXTBSY` if the
  previous exe is still running: kill it before rebuilding.
- When debugging the tray with `dbus-monitor`, don't use `pkill -f` with
  patterns that match your own shell; use `pkill -x`.
