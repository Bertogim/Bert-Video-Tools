# Bert Video Tools

Suite de herramientas de vídeo (descargar, comprimir, info, marca de agua, cola)
100% standalone en **Node.js puro**: sin Tauri, sin Vite, sin paso de
compilación del frontend y sin Python.

```
node server.js
```

y listo: la app sirve su interfaz en `http://localhost:25000` (o el primer
puerto libre entre 25000 y 25100), abre el navegador, y pone un icono en la
bandeja del sistema.

## Características

- **Interfaz web local**: el servidor escucha solo en `127.0.0.1`; el
  frontend se sirve plano (HTML/CSS/JS sin compilar) desde `frontend/`.
- **Bandeja del sistema en Node puro**:
  - Linux: `StatusNotifierItem` + menú `com.canonical.dbusmenu` sobre D-Bus
    (`dbus-next`), icono enviado como `IconPixmap` (no necesita ficheros en
    disco ni librerías del sistema más allá de D-Bus, que ya está en cualquier
    escritorio).
  - Windows: `NotifyIcon` de WinForms lanzado vía PowerShell incrustado.
  - Clic en el icono = abrir la app; menú derecho = *Abrir* / *Salir*.
  - Si la bandeja falla, la app sigue funcionando igualmente.
- **Instancia única**: un segundo arranque no duplica el servidor; con
  `--replace` cierra la instancia anterior y ocupa su puesto.
- **Apertura de vídeo**:
  - pasando la ruta como argumento: `node server.js /ruta/al/video.mkv`
  - asociación "Abrir con" del sistema operativo
  - arrastrando el archivo a la ventana
  - `Ctrl+V` (pegar ruta/portapapeles)

## Requisitos

- Node.js 18 o superior (sin dependencias de compilación).
- `ffmpeg`/`ffprobe`/`yt-dlp` en el PATH, o en la carpeta de datos de la app
  (`~/.local/share/bertogim-video-tools/Video/tools` en Linux), donde se
  descargan automáticamente si faltan.
- Linux: cualquier escritorio con soporte de bandeja SNI (Cinnamon, KDE,
  GNOME con extensión AppIndicator, XFCE...). Windows: PowerShell (viene de
  serie).

## Uso

| Acción | Cómo |
| --- | --- |
| Arrancar | `node server.js` |
| Reemplazar la instancia en marcha | `node server.js --replace` |
| Abrir un vídeo directamente | `node server.js /ruta/video.mkv` |
| Sin bandeja | `node server.js --no-tray` |
| Cerrar la app | menú del tray → *Salir*, o botón de apagado en la web |

## Estructura

```
server.js               servidor HTTP + arranque (instancia única, tray, CLI)
frontend/               interfaz servida tal cual (JS plano, sin build)
backend/
  api.js                API de comandos del frontend (descarga, compresión...)
  events.js             eventos SSE
  modules/
    tray.js             bandeja del sistema (D-Bus SNI / PowerShell)
    streamServer.js     servidor de streaming de vídeo (rango de bytes)
    variables.js        rutas de datos, tools, salida...
assets/                 icono de la app (PNG/ICO)
```

## API interna (referencia rápida)

| Ruta | Método | Función |
| --- | --- | --- |
| `/api/info` | GET | versión, rutas y estado del servidor |
| `/api/cmd` | POST | ejecuta un comando del backend |
| `/api/events` | GET | stream de eventos (SSE) |
| `/api/shutdown` | POST | cierra la app |
| `/local/<ruta>` | GET | sirve un fichero local (streaming con rangos) |

## Notas técnicas

- El frontend es JS plano: edita y recarga, no hay `npm run build` ni pasos de
  sincronización.
- La bandeja de Linux no depende de Python ni de AppIndicator: habla D-Bus
  directamente con el `StatusNotifierWatcher` del escritorio y registra el menú
  con la especificación `com.canonical.dbusmenu`.
- El directorio de datos es `$HOME/.local/share/bertogim-video-tools/Video`
  (Linux) o `%APPDATA%/bertogim-video-tools/Video` (Windows).

## Ejecutable único (SEA)

`node build-sea.mjs` genera `dist/BertVideoTools`: un solo fichero con Node
embebido, el frontend y el icono dentro (no necesita Node instalado). Requiere
un Node 20+ para generar el blob (`--host /ruta/node` o `NODE_SEA=/ruta/node`)
y `esbuild`+`postject` (los busca en `node_modules/` del proyecto o en las
rutas del entorno `ESBUILD_BIN`/`POSTJECT_BIN`).

- Linux: `node build-sea.mjs` → `dist/BertVideoTools`
- Windows: `node build-sea.mjs --win /ruta/a/node.exe` (node.exe v20+ x64) →
  `dist/BertVideoTools.exe`

ffmpeg/ffprobe/yt-dlp NO van dentro (engordarían el ejecutable con cientos de
MB): la app los descarga a la carpeta de datos en el primer uso, igual que la
versión normal. En un ejecutable de ~120 MB pesa casi todo el runtime de Node;
tu código y assets embebidos son menos de 1 MB.

### Releases

Los binarios no se suben a mano: al pushear un tag `v*` (p. ej. `v0.1.1`)
GitHub Actions los compila en runners nativos de Ubuntu y Windows, les pasa un
smoke test y crea el release con `github-actions[bot]` como autor, incluyendo
las notas de la versión (de `CHANGELOG.md`), el commit exacto y los SHA-256 de
cada fichero.
