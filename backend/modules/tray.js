// Bandeja del sistema en Node puro (sin Python, sin scripts externos).
//
// - Linux: StatusNotifierItem (org.kde.StatusNotifierItem) + menu
//   (com.canonical.dbusmenu) sobre D-Bus via dbus-next (JS puro, se empaqueta
//   bien dentro de un ejecutable SEA). El icono se envia como IconPixmap
//   (ARGB big-endian, tal y como pide la especificacion SNI), asi que no hace
//   falta ningun fichero en disco: en modo SEA el PNG embebido vale.
// - Windows: NotifyIcon de WinForms via PowerShell incrustado (mismo patron
//   que powershellPick en api.js). Ahi si hace falta un .ico en disco.
//
// El tray vive EN ESTE PROCESO (antes era un hijo python con watchdog): si el
// servidor muere, el proceso entero muere y el icono desaparece solo, asi que
// el watchdog del antiguo tray.py sobra. Solo queda un watchdog en Windows
// (PowerShell es un proceso aparte por fuerza).

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import dbus from 'dbus-next';
import { PNG } from 'pngjs';

const { Interface, property, method, signal } = dbus.interface;

const ITEM_PATH = '/StatusNotifierItem';
const MENU_PATH = '/StatusNotifierItem/MenuBar';

// PNG (RGBA) -> ARGB32 en orden de red (A,R,G,B), formato que espera SNI.
function pngToArgb(buf) {
  const img = PNG.sync.read(buf);
  const argb = Buffer.alloc(img.width * img.height * 4);
  for (let i = 0, o = 0; i < img.data.length; i += 4, o += 4) {
    argb[o] = img.data[i + 3]; // A
    argb[o + 1] = img.data[i]; // R
    argb[o + 2] = img.data[i + 1]; // G
    argb[o + 3] = img.data[i + 2]; // B
  }
  return { width: img.width, height: img.height, data: argb };
}

// ---------------------------------------------------------------------------
// Linux: StatusNotifierItem + dbusmenu
// ---------------------------------------------------------------------------

class StatusNotifierItemIface extends Interface {
  constructor(svc) {
    super('org.kde.StatusNotifierItem');
    this.svc = svc;
  }
  get Category() { return 'ApplicationStatus'; }
  get Id() { return 'bert-video-tools'; }
  get Title() { return 'Bert Video Tools'; }
  get Status() { return 'Active'; }
  get WindowId() { return 0; }
  get IconName() { return ''; }
  // La especificacion SNI pide a(iiay): lista de (width, height, datos ARGB).
  get IconPixmap() {
    const p = this.svc.pixmap;
    return p ? [[p.width, p.height, p.data]] : [];
  }
  get OverlayIconName() { return ''; }
  get OverlayIconPixmap() { return []; }
  get AttentionIconName() { return ''; }
  get AttentionIconPixmap() { return []; }
  get AttentionMovieName() { return ''; }
  get ToolTip() { return ['', [], 'Bert Video Tools', this.svc.url]; }
  get Menu() { return MENU_PATH; }
  get ItemIsMenu() { return false; }
  get IconThemePath() { return ''; }

  Activate(x, y) { try { this.svc.onOpen(); } catch {} }
  SecondaryActivate(x, y) { try { this.svc.onOpen(); } catch {} }
  Scroll(delta, orientation) { /* nada */ }
  ContextMenu(x, y) { /* el host abre el menu el solo via dbusmenu */ }

  // Senales (dbus-next reemplaza estos metodos para emitir sobre el bus).
  NewIcon() {}
  NewTitle() {}
  NewStatus(s) {}
  NewToolTip() {}
}

class DbusMenuIface extends Interface {
  constructor(svc) {
    super('com.canonical.dbusmenu');
    this.svc = svc;
  }
  get Version() { return 3; }
  get TextDirection() { return 'ltr'; }
  get Status() { return 'normal'; }
  get IconThemePath() { return []; }

  // libdbusmenu (xapp/Cinnamon) declara la salida como DOS argumentos:
  // 'u' y '(ia{sv}av)' SIN desenvolver (firma total '(u(ia{sv}av))').
  // El spec de SNI dice 'v', pero GDBus compara la firma literal y rechaza
  // '(uv)' con "returned type '(uv)' but expected '(u(ia{sv}av))'".
  GetLayout(parentId, recursionDepth, propertyNames) {
    return [this.svc.revision, this.svc.layoutVariant(parentId)];
  }
  // (ai ids, as propertyNames) -> a(ia{sv})
  // OJO: outSignature tiene UN solo miembro, dbus-next envuelve el retorno
  // el solo (body = [body]); devolver el array directamente, sin envolver.
  GetGroupProperties(ids, propertyNames) {
    return ids.map((id) => [id, this.svc.itemProps(id)]);
  }
  // (i id, as propertyNames) -> a{sv}
  GetItemProperties(id, propertyNames) {
    return this.svc.itemProps(id);
  }
  // (i id) -> b
  AboutToShow(id) { return false; }
  // (i id, s event, v data, u timestamp)
  // Solo 'clicked' dispara acciones; 'opened'/'closed' (al desplegar el
  // menu) llegan aqui tambien y no deben abrir la app.
  Event(id, event, data, timestamp) { if (event === 'clicked') this.svc.click(id); }
  EventGroup(events) {
    for (const ev of events) if (ev[1] === 'clicked') this.svc.click(ev[0]);
    return [];
  }
  // (ai ids) -> (ai updates, ai errors)
  AboutToShowGroup(ids) { return [[], []]; }

  LayoutUpdated(revision, parent) { /* senal: se emite con this.LayoutUpdated() */ }
  ItemsPropertiesUpdated(updated, removed) { /* senal */ }
  ItemActivationRequested(id, timestamp) { /* senal */ }
}

// Decoradores aplicados a mano: dbus-next usa el formato legacy de Babel
// (descriptor = { key, descriptor }, con finisher que hay que ejecutar).
// Aplicamos el decorador, ejecutamos su finisher y, para las senales
// (que reescriben el metodo para emitir), volvemos a definirlo en el
// prototipo con el valor devuelto.
const D = (decorator, opts, klass, key) => {
  const desc = { key, descriptor: Object.getOwnPropertyDescriptor(klass.prototype, key) };
  const result = decorator(opts)(desc);
  if (result && result.finisher) result.finisher(klass);
  if (result && result.descriptor && result.descriptor.value) {
    Object.defineProperty(klass.prototype, key, result.descriptor);
  }
};

// org.kde.StatusNotifierItem
D(property, { signature: 's' }, StatusNotifierItemIface, 'Category');
D(property, { signature: 's' }, StatusNotifierItemIface, 'Id');
D(property, { signature: 's' }, StatusNotifierItemIface, 'Title');
D(property, { signature: 's' }, StatusNotifierItemIface, 'Status');
D(property, { signature: 'i' }, StatusNotifierItemIface, 'WindowId');
D(property, { signature: 's' }, StatusNotifierItemIface, 'IconName');
D(property, { signature: 'a(iiay)' }, StatusNotifierItemIface, 'IconPixmap');
D(property, { signature: 's' }, StatusNotifierItemIface, 'OverlayIconName');
D(property, { signature: 'a(iiay)' }, StatusNotifierItemIface, 'OverlayIconPixmap');
D(property, { signature: 's' }, StatusNotifierItemIface, 'AttentionIconName');
D(property, { signature: 'a(iiay)' }, StatusNotifierItemIface, 'AttentionIconPixmap');
D(property, { signature: 's' }, StatusNotifierItemIface, 'AttentionMovieName');
D(property, { signature: '(sa(iiay)ss)' }, StatusNotifierItemIface, 'ToolTip');
D(property, { signature: 'o' }, StatusNotifierItemIface, 'Menu');
D(property, { signature: 'b' }, StatusNotifierItemIface, 'ItemIsMenu');
D(property, { signature: 's' }, StatusNotifierItemIface, 'IconThemePath');
D(method, { inSignature: 'ii', outSignature: '' }, StatusNotifierItemIface, 'Activate');
D(method, { inSignature: 'ii', outSignature: '' }, StatusNotifierItemIface, 'SecondaryActivate');
D(method, { inSignature: 'is', outSignature: '' }, StatusNotifierItemIface, 'Scroll');
D(method, { inSignature: 'ii', outSignature: '' }, StatusNotifierItemIface, 'ContextMenu');
D(signal, { signature: '' }, StatusNotifierItemIface, 'NewIcon');
D(signal, { signature: '' }, StatusNotifierItemIface, 'NewTitle');
D(signal, { signature: 's' }, StatusNotifierItemIface, 'NewStatus');
D(signal, { signature: '' }, StatusNotifierItemIface, 'NewToolTip');

// com.canonical.dbusmenu
D(property, { signature: 'u' }, DbusMenuIface, 'Version');
D(property, { signature: 's' }, DbusMenuIface, 'TextDirection');
D(property, { signature: 's' }, DbusMenuIface, 'Status');
D(property, { signature: 'as' }, DbusMenuIface, 'IconThemePath');
D(method, { inSignature: 'iias', outSignature: 'u(ia{sv}av)' }, DbusMenuIface, 'GetLayout');
D(method, { inSignature: 'aias', outSignature: 'a(ia{sv})' }, DbusMenuIface, 'GetGroupProperties');
D(method, { inSignature: 'ias', outSignature: 'a{sv}' }, DbusMenuIface, 'GetItemProperties');
D(method, { inSignature: 'i', outSignature: 'b' }, DbusMenuIface, 'AboutToShow');
D(method, { inSignature: 'isvu', outSignature: '' }, DbusMenuIface, 'Event');
D(method, { inSignature: 'a(isvu)', outSignature: 'ai' }, DbusMenuIface, 'EventGroup');
D(method, { inSignature: 'ai', outSignature: 'aiai' }, DbusMenuIface, 'AboutToShowGroup');
D(signal, { signature: 'ui' }, DbusMenuIface, 'LayoutUpdated');
D(signal, { signature: 'a(ia{sv})a(ias)' }, DbusMenuIface, 'ItemsPropertiesUpdated');
D(signal, { signature: 'iu' }, DbusMenuIface, 'ItemActivationRequested');

// Nombres de watcher SNI conocidos + rutas tipicas. Cinnamon/Mint usa la
// variante xapp (org.x.StatusNotifierWatcher), el resto la clasica de KDE.
const WATCHERS = [
  'org.kde.StatusNotifierWatcher',
  'org.x.StatusNotifierWatcher',
  'org.ayatana.StatusNotifierWatcher',
];
// Cinnamon/Mint (xapp) usa /org/x/StatusNotifierWatcher; el resto, la raiz.
const WATCHER_PATHS = [
  '/org/x/StatusNotifierWatcher',
  '/StatusNotifierWatcher',
  '/XAppStatusNotifierWatcher',
  '/SNIWatcher',
];

function itemProps(id, url) {
  if (id === 0) return { 'children-display': new dbus.Variant('s', 'submenu') };
  const label = id === 1 ? 'Abrir Bert Video Tools' : 'Salir';
  return {
    label: new dbus.Variant('s', label),
    type: new dbus.Variant('s', 'standard'),
    enabled: new dbus.Variant('b', true),
    visible: new dbus.Variant('b', true),
  };
}

async function tryRegister(bus, watcher, watcherPath, itemName) {
  const msg = new dbus.Message({
    type: dbus.MessageType.METHOD_CALL,
    destination: watcher,
    path: watcherPath,
    interface: 'org.kde.StatusNotifierWatcher',
    member: 'RegisterStatusNotifierItem',
    signature: 's',
    body: [itemName],
  });
  // Con timeout: si un watcher no responde, no puede bloquear el bucle de
  // reintentos para siempre.
  await Promise.race([
    bus.call(msg),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
  ]);
}

async function registerLoop(bus, itemName) {
  // Reintentos largos: si el panel no esta todavia (arranque de sesion), el
  // icono aparece en cuanto el watcher este disponible.
  for (let round = 0; round < 20; round++) {
    for (const watcher of WATCHERS) {
      for (const watcherPath of WATCHER_PATHS) {
        try {
          await tryRegister(bus, watcher, watcherPath, itemName);
          console.log(`Bandeja registrada en ${watcher}${watcherPath}`);
          return true;
        } catch { /* probamos la siguiente combinacion */ }
      }
    }
    await new Promise((r) => setTimeout(r, 30000));
  }
  console.error('No se encontro ningun StatusNotifierWatcher: la bandeja quedara sin icono (la app sigue funcionando).');
  return false;
}

async function startTrayLinux({ port, url, onOpen, onQuit, iconPng }) {
  const svc = {
    url,
    onOpen,
    onQuit,
    revision: 1,
    pixmap: iconPng ? pngToArgb(iconPng) : null,
    click(id) {
      try { if (id === 1) onOpen(); else if (id === 2) onQuit(); } catch (e) { console.error(e); }
    },
    itemProps(id) { return itemProps(id, this.url); },
    layoutVariant(parentId) {
      const node = (id, props, children) => [id, props, children];
      if (parentId === 0) {
        const kids = [1, 2].map((id) => new dbus.Variant('(ia{sv}av)', node(id, itemProps(id), [])));
        return node(0, itemProps(0), kids);
      }
      return node(parentId, itemProps(parentId), []);
    },
  };

  const bus = dbus.sessionBus();
  const sni = new StatusNotifierItemIface(svc);
  const menu = new DbusMenuIface(svc);
  bus.export(ITEM_PATH, sni);
  bus.export(MENU_PATH, menu);

  const itemName = `org.kde.StatusNotifierItem-${process.pid}-1`;
  await bus.requestName(itemName);

  // Aviso a clientes ya conectados (Cinnamon construye el cliente antes de
  // que terminemos de registrar): les empuja el layout.
  try { menu.LayoutUpdated(svc.revision, 0); } catch {}

  registerLoop(bus, itemName).catch(() => {});

  return {
    stop() {
      try { bus.unexport(ITEM_PATH, sni); } catch {}
      try { bus.unexport(MENU_PATH, menu); } catch {}
      try { bus.disconnect(); } catch {}
    },
  };
}

// ---------------------------------------------------------------------------
// Windows: NotifyIcon via PowerShell (proceso aparte -> si mantiene watchdog)
// ---------------------------------------------------------------------------

const PS_TRAY = String.raw`
param([int]$Port, [string]$Url, [int]$ParentPid, [string]$IconPath)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$ni = New-Object System.Windows.Forms.NotifyIcon
$ni.Icon = New-Object System.Drawing.Icon($IconPath)
$ni.Text = 'Bert Video Tools'
$ni.Visible = $true

$script:running = $true
function OpenApp { Start-Process $Url }
function QuitApp {
  try { Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $Port + '/api/shutdown') -Method POST | Out-Null } catch {}
  $script:running = $false
  $ni.Visible = $false
  [System.Windows.Forms.Application]::Exit($null)
}

$menu = New-Object System.Windows.Forms.ContextMenu
$mOpen = New-Object System.Windows.Forms.MenuItem('Abrir Bert Video Tools')
$mOpen.add_Click({ OpenApp })
$mQuit = New-Object System.Windows.Forms.MenuItem('Salir')
$mQuit.add_Click({ QuitApp })
[void]$menu.MenuItems.Add($mOpen)
[void]$menu.MenuItems.Add($mQuit)
$ni.ContextMenu = $menu

$ni.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { OpenApp } })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  if (-not $script:running) { return }
  $p = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
  if (-not $p) {
    $script:running = $false
    $ni.Visible = $false
    [System.Windows.Forms.Application]::Exit($null)
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
`;

function startTrayWindows({ port, url, appDataDir, iconIcoPath }) {
  try {
    const psPath = path.join(appDataDir, 'tray.ps1');
    fs.writeFileSync(psPath, PS_TRAY, 'utf-8');
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath,
      '-Port', String(port), '-Url', url,
      '-ParentPid', String(process.pid), '-IconPath', iconIcoPath || '',
    ], { stdio: 'ignore', windowsHide: true });
    ps.unref();
    console.log('Bandeja del sistema iniciada (clic = abrir, menu derecho = salir)');
    return {
      stop() { try { ps.kill(); } catch {} },
    };
  } catch (e) {
    console.error('No se pudo iniciar la bandeja:', e.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// API publica
// ---------------------------------------------------------------------------

export async function startTray(opts) {
  if (process.argv.includes('--no-tray')) return null;
  try {
    if (process.platform === 'win32') return startTrayWindows(opts);
    const handle = await startTrayLinux(opts);
    console.log('Bandeja del sistema iniciada (clic = abrir, menu derecho = salir)');
    return handle;
  } catch (e) {
    console.error('No se pudo iniciar la bandeja:', e.message);
    return null;
  }
}
