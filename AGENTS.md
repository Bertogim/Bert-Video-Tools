# Notes for AI agents working on this repo

Practical rules for any AI agent (or human) touching this codebase. Read this
before making changes.

## Releases: always pre-release (for now)

**Every release must be created as a PRE-RELEASE.** This is an explicit
decision of the owner while the standalone version matures; it is not an
accident or an oversight.

- It is already wired in `.github/workflows/release.yml` (`gh release create
  --prerelease`). Do NOT remove that flag.
- If you create a release by hand (`gh release create ...`), pass `--prerelease`
  too.
- Only stop marking releases as pre-release when the owner explicitly says the
  app is stable.

## How releases work

- Releases are triggered by pushing a `v*` tag. GitHub Actions builds the
  Linux and Windows binaries on native runners, smoke-tests them and creates
  the release with `github-actions[bot]` as author.
- Release notes come from the `## [x.y.z]` section of `CHANGELOG.md` that
  matches the tag. So a release requires, in this order:
  1. A new section in `CHANGELOG.md` (Keep a Changelog format).
  2. The version in `package.json` bumped to match.
  3. Commit, then `git tag vX.Y.Z && git push --tags`.

## Architecture (what not to break)

- This is the **standalone Node.js fork** of a Tauri app: same frontend, same
  backend modules, but the Tauri shell is replaced by `server.js` (HTTP on
  127.0.0.1) + the system browser + a pure-Node tray.
- The external tools (ffmpeg, ffprobe, yt-dlp, mkvmerge) are **not bundled**:
  `backend/modules/toolsDownloader.js` downloads them on first use into
  `appDataDir/tools` (see `variables.js` for the URL list per OS). Do not embed
  them in the SEA binary; do not rely on system-installed tools either.
- The frontend is **plain JS, no build step**: files in `frontend/` are served
  as-is. Do not introduce Vite/bundlers.
- Frontend ↔ backend communication: `POST /api/cmd` (commands, see
  `backend/api.js`) and `GET /api/events` (SSE, `backend/events.js`).
  `frontend/UtilJS/bridge.js` is the only bridge; new IPC goes through it.
- Runtime dependencies are intentionally minimal: `dbus-next` and `pngjs`.
  Ask before adding new ones.
- Everything is written in English (code, comments, docs). Console messages
  left by the backend may stay in Spanish.

## Server flags (server.js)

- `--no-tray`: skip the system tray (CI/tests).
- `--no-browser`: do not auto-open the browser on startup (CI/servers/tests).
- `--replace`: kill the previous instance first.

A fresh instance always opens the UI in the browser by default — the user
must never need to launch the app twice to see a window.
