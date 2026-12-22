# Bert Video Tools (standalone, Node.js sin Tauri)

Versión de escritorio de Bert Video Tools hecha **solo con Node.js**: no usa
Tauri, ni Electron, ni Vite. Es un servidor HTTP en `127.0.0.1` con icono en
la bandeja del sistema; al hacer clic se abre en tu navegador.

## Uso

```bash
npm install
npm start            # = node server.js
```

- Arranca en `http://127.0.0.1:25000`. Si el puerto está ocupado prueba
  25001, 25002… y **guarda el elegido** en
  `~/.local/share/bertogim-video-tools/Video/standalone-port.json`
  (Windows: `%APPDATA%\bertogim-video-tools\Video\`).
- Si ya hay una instancia corriendo te avisa (`Ya hay una instancia…`) y abre
  el navegador en ella. Para reiniciarla: `node server.js --replace`.
- `node server.js --no-tray` arranca sin icono de bandeja.
- `node server.js "/ruta/al/video.mp4"` abre la app con ese vídeo (Abrir con /
  arrastrar encima del icono). Si ya está corriendo, se lo pasa a la instancia
  activa y se cierra.

## Bandeja del sistema

Al arrancar se lanza `scripts/tray.py` (Python + Ayatana AppIndicator en
Linux; requiere `python3-gi` y el typelib de AppIndicator/Ayatana):

- **Clic** en el icono → abre el navegador en `http://127.0.0.1:<puerto>`
- **Clic derecho → Salir** → cierra el servidor y quita el icono

## Integración con el SO (Abrir con / arrastrar al icono)

- **Linux** (sin root): `bash scripts/install-linux.sh`
  - Crea `~/.local/share/applications/bert-video-tools.desktop` con
    `Exec=node …/server.js %F` → aparece en *Abrir con* del explorador.
  - Crea un icono en el escritorio: doble clic abre la app y **arrastrar un
    vídeo encima del icono se lo abre directamente**.
- **Windows** (sin admin): `powershell -ExecutionPolicy Bypass -File scripts/install-windows.ps1`
  - Registra el ProgID en `HKCU` con `shell\open\command` → `node.exe server.js "%1"`,
    asocia las extensiones de vídeo en `OpenWithProgids` y crea un acceso
    directo en el Escritorio (arrastrar un vídeo encima funciona igual).
- macOS no está soportado en esta versión.

## Cómo meter un vídeo

1. **Abrir con** el programa (clic derecho sobre el vídeo) — Linux y Windows.
2. **Arrastrar el vídeo encima del icono del escritorio**.
3. **Pegar la ruta** en la caja de texto de la app con Ctrl+V (en Linux,
   Ctrl+C sobre el archivo en el explorador y Ctrl+V; en Windows, Shift+clic
   derecho → *Copiar como ruta* y Ctrl+V).
4. **Soltar la ruta encima de la caja de texto** de la app (cuando el
   navegador la suelta como texto).
5. Arrastrar el archivo **dentro** del navegador: si el navegador no da la
   ruta, la app te muestra el aviso con las alternativas según tu SO.

## Estructura

```
server.js               servidor HTTP 127.0.0.1 + instancia única + SSE + bandeja
backend/api.js          comandos (equivalente a node_main.js del Tauri)
backend/events.js       hub SSE (sustituye al stdout del backend)
backend/modules/        lógica reutilizada del backend original (jobs, ffmpeg, …)
frontend/               frontend servido tal cual (módulos ES, sin build)
  UtilJS/bridge.js      fetch('/api/cmd') + EventSource('/api/events') en vez de invoke/listen
public/                 copia servida de frontend/ (npm run sync:public)
scripts/tray.py         bandeja del sistema (clic = abrir, derecho = salir)
scripts/install-linux.sh / install-windows.ps1   integración Abrir con + icono
```

Tras editar el frontend: `npm run sync:public` para copiarlo a `public/`.

La versión original con Tauri vive en el repo privado
`Bertogim/Bert-Video-Tools-Tauri`.
