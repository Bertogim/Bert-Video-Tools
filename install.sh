#!/usr/bin/env bash
# Instalador de Bert Video Tools para Linux.
#
#   ./install.sh           instala (node del sistema + deps + entrada de menu)
#   ./install.sh --uninstall   desinstala
#
# Que hace la instalacion:
#   1. Comprueba Node.js >= 18 (si falta, intenta instalarlo con el gestor del
#      sistema: apt/dnf/pacman).
#   2. npm install --omit=dev (solo dbus-next + pngjs).
#   3. Wrapper en ~/.local/bin/bert-video-tools (acepta la ruta de un video
#      como argumento, para "Abrir con").
#   4. Entrada de menu en ~/.local/share/applications con el icono de la app.
set -euo pipefail

APP_NAME="Bert Video Tools"
APP_ID="bert-video-tools"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICONS_DIR="${HOME}/.local/share/icons/hicolor/128x128/apps"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "${BIN_DIR}/${APP_ID}" "${DESKTOP_DIR}/${APP_ID}.desktop" \
        "${ICONS_DIR}/${APP_ID}.png"
  update-desktop-database "${DESKTOP_DIR}" 2>/dev/null || true
  echo "Desinstalado. Los datos de la app (~/.local/share/bertogim-video-tools) no se tocan."
  exit 0
fi

# ---------- 1. Node ----------

need_node=1
if command -v node >/dev/null 2>&1; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  if [[ "$major" -ge 18 ]]; then
    need_node=0
    echo "Node $(node --version) OK"
  else
    echo "Node $(node --version) es demasiado viejo (se necesita >= 18)."
  fi
fi

if [[ "$need_node" == 1 ]]; then
  echo "Instalando Node.js..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y nodejs npm
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y nodejs npm
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --noconfirm nodejs npm
  else
    echo "No se encontro un gestor de paquetes conocido. Instala Node.js >= 18 a mano:"
    echo "  https://nodejs.org   (o usa nvm)"
    exit 1
  fi
fi

# ---------- 2. Dependencias ----------

echo "Instalando dependencias (dbus-next + pngjs)..."
( cd "$APP_DIR" && npm install --omit=dev --no-fund --no-audit )

# ---------- 3. Wrapper ----------

mkdir -p "$BIN_DIR"
cat > "${BIN_DIR}/${APP_ID}" <<EOF
#!/usr/bin/env bash
# Bert Video Tools: acepta la ruta de un video como argumento (Abrir con).
exec node "${APP_DIR}/server.js" "\$@"
EOF
chmod +x "${BIN_DIR}/${APP_ID}"

# ---------- 4. Entrada de menu ----------

mkdir -p "$DESKTOP_DIR" "$ICONS_DIR"
if [[ -f "${APP_DIR}/assets/icon.png" ]]; then
  cp "${APP_DIR}/assets/icon.png" "${ICONS_DIR}/${APP_ID}.png"
fi
cat > "${DESKTOP_DIR}/${APP_ID}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=Compresion, colas y reproductor de video
Exec=${BIN_DIR}/${APP_ID} %f
Icon=${APP_ID}
Terminal=false
Categories=AudioVideo;Video;
StartupWMClass=${APP_ID}
EOF
update-desktop-database "${DESKTOP_DIR}" 2>/dev/null || true

echo "Instalado:"
echo "  - Comando: ${BIN_DIR}/${APP_ID}   (tambien en el menu de aplicaciones)"
echo "  - Ejecutalo sin argumentos (tray + navegador) o con la ruta de un video."
echo "  - Para desinstalar: ${APP_DIR}/install.sh --uninstall"
