#!/usr/bin/env python3
"""Bandeja del sistema de Bert Video Tools (version standalone, sin Tauri).

- Clic en el icono / "Abrir": abre el navegador en http://localhost:<puerto>
- Clic derecho / "Salir": cierra el servidor y quita el icono
- Si el servidor muere, el icono se autodestruye (watchdog cada 3 s)

Usa Ayatana AppIndicator3 (disponible en el sistema). El puerto se pasa como
argumento o se lee de standalone-port.json en la carpeta de datos.
"""
import json
import os
import subprocess
import sys
import urllib.request

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('AyatanaAppIndicator3', '0.1')
from gi.repository import Gtk, GLib, AyatanaAppIndicator3

# --- Watchdog: si el proceso padre (node) muere o el servidor deja de
# responder, la bandeja se cierra sola (evita iconos huerfanos en el tray).
import os as _os, sys as _sys, time as _time, threading as _threading, urllib.request as _urlreq
_PARENT = int(_sys.argv[2]) if len(_sys.argv) > 2 else 0
_PORT = _sys.argv[1] if len(_sys.argv) > 1 else '25000'
def _watchdog():
    misses = 0
    while True:
        _time.sleep(2)
        if _PARENT:
            try: _os.kill(_PARENT, 0)
            except Exception: _os._exit(0)  # padre muerto: salir ya
        try:
            _urlreq.urlopen('http://127.0.0.1:%s/api/info' % _PORT, timeout=2).read()
            misses = 0
        except Exception:
            misses += 1
            if misses >= 3: _os._exit(0)  # servidor no responde: salir
_threading.Thread(target=_watchdog, daemon=True).start()


APPDATA = os.path.join(os.path.expanduser('~'), '.local', 'share',
                       'bertogim-video-tools', 'Video')
PORT_FILE = os.path.join(APPDATA, 'standalone-port.json')
ICON = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                    '..', 'assets', 'icon.png'))


def get_port():
    if len(sys.argv) > 1:
        return int(sys.argv[1])
    try:
        with open(PORT_FILE) as f:
            return int(json.load(f)['port'])
    except Exception:
        return 25000


PORT = get_port()
URL = f'http://localhost:{PORT}'


def server_alive():
    try:
        with urllib.request.urlopen(f'{URL}/api/info', timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def on_open(_=None):
    subprocess.Popen(['xdg-open', URL],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def on_quit(_=None):
    try:
        req = urllib.request.Request(f'{URL}/api/shutdown', method='POST')
        urllib.request.urlopen(req, timeout=2)
    except Exception:
        pass
    Gtk.main_quit()


def watchdog():
    if not server_alive():
        Gtk.main_quit()
        return False
    return True


def main():
    if not server_alive():
        print('Servidor no disponible; no se muestra el icono.', file=sys.stderr)
        sys.exit(0)

    indicator = AyatanaAppIndicator3.Indicator.new(
        'bert-video-tools', ICON,
        AyatanaAppIndicator3.IndicatorCategory.APPLICATION_STATUS)
    indicator.set_status(AyatanaAppIndicator3.IndicatorStatus.ACTIVE)
    indicator.set_title('Bert Video Tools')

    menu = Gtk.Menu()
    item_open = Gtk.MenuItem(label='Abrir Bert Video Tools')
    item_open.connect('activate', on_open)
    item_quit = Gtk.MenuItem(label='Salir')
    item_quit.connect('activate', on_quit)
    menu.append(item_open)
    menu.append(Gtk.SeparatorMenuItem())
    menu.append(item_quit)
    menu.show_all()
    indicator.set_menu(menu)

    # Algunos temas emiten 'activate' con el clic izquierdo
    try:
        indicator.connect('activate', lambda *a: on_open())
    except Exception:
        pass

    GLib.timeout_add_seconds(3, watchdog)
    print(f'Icono de bandeja activo -> {URL}')
    Gtk.main()


if __name__ == '__main__':
    main()
