# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/);
el versionado sigue [SemVer](https://semver.org/lang/es/). Cada release se
publica con binarios compilados por GitHub Actions (ver pie del release).

## [0.1.1] - 2026-12-22

### Añadido
- **Ejecutable único** para Linux y Windows (Node embebido, sin instalar nada):
  doble clic y funciona. El frontend, los assets y el icono van dentro del
  binario; ffmpeg/ffprobe/yt-dlp se descargan aparte en el primer uso.
- Bandeja del sistema en **Node puro**, multiplataforma:
  - Linux: `StatusNotifierItem` + `com.canonical.dbusmenu` por D-Bus
    (`dbus-next`), con icono por `IconPixmap` (PNG → ARGB). Sin Python, sin
    AppIndicator, sin dependencias del escritorio.
  - Windows: `NotifyIcon` (WinForms) vía PowerShell incrustado.
  - Si la bandeja falla, la app sigue viva (el fallo no la tumba).
- Instalador Linux (`install.sh`): Node del sistema + deps + entrada de menú +
  wrapper en `~/.local/bin` para "Abrir con".
- Build portable de Windows (`build-win.mjs`): ZIP con launcher nativo de
  ~20 KB que busca Node (portable incluido, PATH o instalador oficial).

### Arreglado
- Menú contextual de la bandeja en Linux (Cinnamon/MATE y derivados de xapp):
  `GetGroupProperties` devolvía el árbol mal envuelto y el watcher lo mostraba
  vacío. Ahora se listan los ítems y responden ("Abrir", "Salir" verificados).
- Primer arranque: la carpeta de datos no existía cuando los módulos guardaban
  configuración antes de que el servidor la creara (fallaba el primer guardado).
- `__dirname` perdido en `server.js` tras la modularización: `node server.js`
  no arrancaba en desarrollo (el ejecutable empaquetado sí).

### Cambiado
- Frontend 100% JS plano: sin Vite, sin build, sin carpeta `public/` — los
  `.js` viven en `frontend/UtilJS/` y se sirven tal cual. Editar y recargar.
- Eliminado `scripts/` (tray Python y demás): nada del runtime depende ya de
  Python.
- Streaming: se reutiliza el ffmpeg vivo en reconexiones y se responde 200
  chunked sin rangos falsos; ráfaga inicial de lectura
  (`-readrate_initial_burst 5`) para que el vídeo arranque al instante.
- Selector de ficheros sin caja de ruta: Ctrl+V, argv y "Abrir con".
- Dependencias mínimas: solo `dbus-next` y `pngjs` (más `esbuild`/`postject`
  como devDependencies del build).

## [0.1.0] - 2026-12-21

- Primera versión standalone en Node.js (sin Tauri): servidor en `127.0.0.1`,
  bandeja del sistema, reproductor con streaming por rangos, colas de
  compresión y descargas con yt-dlp.
