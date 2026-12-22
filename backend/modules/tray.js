// System tray in pure Node (no Python, no external scripts).
//
// - Linux: StatusNotifierItem (org.kde.StatusNotifierItem) + menu
//   (com.canonical.dbusmenu) over D-Bus via dbus-next (pure JS, packages
//   fine inside a SEA executable). The icon is sent as IconPixmap
//   (ARGB big-endian, as the SNI spec requires), so no file on disk is
//   needed: in SEA mode the embedded PNG is enough.
// - Windows: WinForms NotifyIcon via embedded PowerShell (same pattern as
//   powershellPick in api.js). There a .ico on disk is actually required.
//
// The tray lives IN THIS PROCESS (it used to be a python child with a
// watchdog): if the server dies, the whole process dies and the icon
// disappears on its own, so the old tray.py watchdog is unnecessary. Only
// the Windows watchdog remains (PowerShell is a separate process anyway).

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import dbus from 'dbus-next';
import { PNG } from 'pngjs';

const { Interface, property, method, signal } = dbus.interface;

const ITEM_PATH = '/StatusNotifierItem';
const MENU_PATH = '/StatusNotifierItem/MenuBar';

// PNG (RGBA) -> ARGB32 in network order (A,R,G,B), the format SNI expects.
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
  // The SNI spec asks for a(iiay): a list of (width, height, ARGB data).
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
  Scroll(delta, orientation) { /* nothing */ }
  ContextMenu(x, y) { /* the host opens the menu itself via dbusmenu */ }

  // Signals (dbus-next replaces these methods to emit on the bus).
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

  // libdbusmenu (xapp/Cinnamon) declares the output as TWO arguments:
  // 'u' and '(ia{sv}av)' UNWRAPPED (total signature '(u(ia{sv}av))').
  // The SNI spec says 'v', but GDBus compares the literal signature and
  // rejects '(uv)' with "returned type '(uv)' but expected '(u(ia{sv}av))'".
  GetLayout(parentId, recursionDepth, propertyNames) {
    return [this.svc.revision, this.svc.layoutVariant(parentId)];
  }
  // (ai ids, as propertyNames) -> a(ia{sv})
  // NOTE: outSignature has a SINGLE member, dbus-next wraps the return
  // value by itself (body = [body]); return the array directly, unwrapped.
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
  // Only 'clicked' triggers actions; 'opened'/'closed' (when the menu is
  // expanded) also arrive here and must not open the app.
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

// Decorators applied by hand: dbus-next uses Babel's legacy format
// (descriptor = { key, descriptor }, with a finisher that must be run).
// We apply the decorator, run its finisher and, for signals (which rewrite
// the method to emit), redefine it on the prototype with the returned
// value.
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

// Known SNI watcher names + typical paths. Cinnamon/Mint uses the xapp
// variant (org.x.StatusNotifierWatcher), the rest the classic KDE one.
const WATCHERS = [
  'org.kde.StatusNotifierWatcher',
  'org.x.StatusNotifierWatcher',
  'org.ayatana.StatusNotifierWatcher',
];
// Cinnamon/Mint (xapp) uses /org/x/StatusNotifierWatcher; the rest, the root.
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
  // With a timeout: an unresponsive watcher cannot block the retry loop
  // forever.
  await Promise.race([
    bus.call(msg),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
  ]);
}

async function registerLoop(bus, itemName) {
  // Long retries: when the panel is not up yet (session startup), the icon
  // appears as soon as the watcher becomes available.
  for (let round = 0; round < 20; round++) {
    for (const watcher of WATCHERS) {
      for (const watcherPath of WATCHER_PATHS) {
        try {
          await tryRegister(bus, watcher, watcherPath, itemName);
          console.log(`Bandeja registrada en ${watcher}${watcherPath}`);
          return true;
        } catch { /* try the next combination */ }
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

  // Notify already-connected clients (Cinnamon builds its client before we
  // finish registering): push the layout to them.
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
// Windows: NotifyIcon via PowerShell (separate process -> watchdog still needed)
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
// Public API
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
