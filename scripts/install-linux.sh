#!/usr/bin/env bash
# Integra Bert Video Tools en Linux (solo usuario actual, sin root):
#  - icono de escritorio (doble clic abre la app; arrastrar un video encima
#    del icono se lo pasa como argumento thanks a %F)
#  - entrada "Abrir con" en el explorador de archivos para videos
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
ICON_SRC="$ROOT/assets/icon.png"
APPS_DIR="$HOME/.local/share/applications"
ICONS_DIR="$HOME/.local/share/icons/hicolor/128x128/apps"
DESKTOP_DIR="$HOME/Desktop"
[ -d "$DESKTOP_DIR" ] || DESKTOP_DIR="$HOME/Escritorio"

mkdir -p "$APPS_DIR" "$ICONS_DIR" "$DESKTOP_DIR"

# Icono del tema (para la bandeja y el .desktop)
cp "$ICON_SRC" "$ICONS_DIR/bert-video-tools.png"

# .desktop: %F pasa las rutas de los archivos abiertos con la app
cat > "$APPS_DIR/bert-video-tools.desktop" <<EOF
[Desktop Entry]
Name=Bert Video Tools
Comment=Herramientas de video (version standalone Node.js)
Exec=$NODE_BIN "$ROOT/server.js" %F
Icon=bert-video-tools
Terminal=false
Type=Application
Categories=AudioVideo;Video;
MimeType=video/mp4;video/x-matroska;video/webm;video/x-msvideo;video/quicktime;video/mpeg;video/x-flv;video/x-ms-wmv;video/3gpp;video/mp2t;video/ogg;
StartupWMClass=bert-video-tools
EOF
chmod +x "$APPS_DIR/bert-video-tools.desktop"

# Icono de escritorio
cat > "$DESKTOP_DIR/Bert Video Tools.desktop" <<EOF
[Desktop Entry]
Name=Bert Video Tools
Comment=Abrir Bert Video Tools (arrastra un video encima para abrirlo con el)
Exec=$NODE_BIN "$ROOT/server.js" %F
Icon=bert-video-tools
Terminal=false
Type=Application
Categories=AudioVideo;Video;
MimeType=video/mp4;video/x-matroska;video/webm;video/x-msvideo;video/quicktime;video/mpeg;
EOF
chmod +x "$DESKTOP_DIR/Bert Video Tools.desktop"

# Refrescar caches para que aparezca ya en "Abrir con"
update-desktop-database "$APPS_DIR" 2>/dev/null || true
gtk-update-icon-cache "$HOME/.local/share/icons/hicolor" 2>/dev/null || true

echo "Listo:"
echo "  - Icono de escritorio: $DESKTOP_DIR/Bert Video Tools.desktop"
echo "  - Abrir con: bert-video-tools.desktop en $APPS_DIR"
echo "  - Arrastra un video encima del icono del escritorio para abrirlo con la app"
