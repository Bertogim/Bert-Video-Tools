#!/usr/bin/env bash
# Bert Video Tools installer for Linux.
#
#   ./install.sh           installs (system node + deps + menu entry)
#   ./install.sh --uninstall   uninstalls
#
# What the installation does:
#   1. Checks Node.js >= 18 (if missing, tries to install it with the system
#      package manager: apt/dnf/pacman).
#   2. npm install --omit=dev (only dbus-next + pngjs).
#   3. Wrapper at ~/.local/bin/bert-video-tools (accepts a video path as an
#      argument, for "Open with").
#   4. Menu entry at ~/.local/share/applications with the app icon.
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
  echo "Uninstalled. The app data (~/.local/share/bertogim-video-tools) is left untouched."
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
    echo "Node $(node --version) is too old (>= 18 required)."
  fi
fi

if [[ "$need_node" == 1 ]]; then
  echo "Installing Node.js..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y nodejs npm
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y nodejs npm
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --noconfirm nodejs npm
  else
    echo "No known package manager found. Install Node.js >= 18 manually:"
    echo "  https://nodejs.org   (or use nvm)"
    exit 1
  fi
fi

# ---------- 2. Dependencies ----------

echo "Installing dependencies (dbus-next + pngjs)..."
( cd "$APP_DIR" && npm install --omit=dev --no-fund --no-audit )

# ---------- 3. Wrapper ----------

mkdir -p "$BIN_DIR"
cat > "${BIN_DIR}/${APP_ID}" <<EOF
#!/usr/bin/env bash
# Bert Video Tools: accepts a video path as an argument (Open with).
exec node "${APP_DIR}/server.js" "\$@"
EOF
chmod +x "${BIN_DIR}/${APP_ID}"

# ---------- 4. Menu entry ----------

mkdir -p "$DESKTOP_DIR" "$ICONS_DIR"
if [[ -f "${APP_DIR}/assets/icon.png" ]]; then
  cp "${APP_DIR}/assets/icon.png" "${ICONS_DIR}/${APP_ID}.png"
fi
cat > "${DESKTOP_DIR}/${APP_ID}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=Video compression, queues and player
Exec=${BIN_DIR}/${APP_ID} %f
Icon=${APP_ID}
Terminal=false
Categories=AudioVideo;Video;
StartupWMClass=${APP_ID}
EOF
update-desktop-database "${DESKTOP_DIR}" 2>/dev/null || true

echo "Installed:"
echo "  - Command: ${BIN_DIR}/${APP_ID}   (also in the applications menu)"
echo "  - Run it with no arguments (tray + browser) or with a video path."
echo "  - To uninstall: ${APP_DIR}/install.sh --uninstall"
