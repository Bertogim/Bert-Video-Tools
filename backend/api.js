// Backend command API, reusing the existing modules.
// Replaces the readline loop of node_main.js: instead of reading JSON from
// stdin, each command arrives via POST /api/cmd.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

import { BIN_DIR, OUT_DIR, binaries } from './modules/variables.js';
import { broadcast } from './events.js';
import SimpleStorage from './modules/storage.js';
import { addJob, getJobs, pauseJob, resumeJob, cancelJob } from './modules/jobs.js';
import { getVideoInfo } from './modules/ffmpegUtils.js';
import { runCommand, newFolderNum } from './modules/runCommand.js';
import { generateCompressionFFmpegCommands } from './modules/compressor/compressor.js';
import { registerStream, pauseStream, resumeStream, startStreamServer } from './modules/streamServer.js';
import { toolsStatus, downloadTools } from './modules/toolsDownloader.js';

const storage = new SimpleStorage('video-tools-config.json');
if (storage.get('OutputFolderNum') === undefined) storage.set('OutputFolderNum', 0);

let streamPort = null;
let STARTED = false;

async function startAll() {
  // The streaming server starts on its own port (finds a free one and saves it)
  try {
    streamPort = await startStreamServer(3000);
    console.log(`[Backend] Servidor de streaming en el puerto ${streamPort}`);
  } catch (e) {
    console.error('[Backend] Error al iniciar el servidor de streaming:', e);
  }

  // External tools (ffmpeg/ffprobe/yt-dlp/mkvmerge): if anything is missing,
  // show the download screen, fetch it and only then open the main UI. This
  // used to be done by the Rust side in the Tauri version.
  try {
    if (!toolsStatus().ready) {
      broadcast('navigate', '/downloading.html');
      await downloadTools();
    }
  } catch (e) {
    console.error('[Backend] La descarga de herramientas fallo:', e);
    broadcast('download-error', { message: (e && e.message) || String(e) });
    return; // stay on downloading.html; the page offers a Retry button
  }
  broadcast('navigate', '/index.html');
}

function getDownloadsDir() {
  return path.join(os.homedir(), 'Downloads');
}

async function moveProcessedVideos(videoPaths, outputFolder) {
  for (const videoPath of videoPaths) {
    const absoluteVideoPath = path.resolve(videoPath);
    const absoluteOutDir = path.resolve(OUT_DIR);
    if (!absoluteVideoPath.startsWith(absoluteOutDir)) continue;
    await fs.promises.mkdir(outputFolder, { recursive: true });
    const destPath = path.join(outputFolder, path.basename(absoluteVideoPath));
    try {
      await fs.promises.rename(absoluteVideoPath, destPath);
      return { success: true, message: `Moved ${path.basename(videoPath)} to ${outputFolder}` };
    } catch (err) {
      if (err.code === 'EXDEV') {
        await fs.promises.copyFile(absoluteVideoPath, destPath);
        await fs.promises.unlink(absoluteVideoPath);
        return { success: true, message: `Moved (copy+delete) ${path.basename(videoPath)}` };
      }
      return { success: false, message: `Failed to move ${path.basename(videoPath)}` };
    }
  }
}

async function copyFileToClipboard(filePath) {
  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) throw new Error('File not found: ' + absolutePath);
  if (process.platform === 'linux') {
    return new Promise((resolve, reject) => {
      const proc = spawn('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list'], { windowsHide: true });
      proc.stdin.write('file://' + absolutePath);
      proc.stdin.end();
      proc.on('close', (code) => code === 0 ? resolve({ success: true }) : reject(new Error('xclip failed with code ' + code)));
      proc.on('error', (err) => reject(new Error('xclip not available: ' + err.message)));
    });
  } else if (process.platform === 'darwin') {
    return new Promise((resolve, reject) => {
      const proc = spawn('osascript', ['-e', 'set the clipboard to (POSIX file "' + absolutePath + '")'], { windowsHide: true });
      proc.on('close', (code) => code === 0 ? resolve({ success: true }) : reject(new Error('osascript failed with code ' + code)));
      proc.on('error', reject);
    });
  } else if (process.platform === 'win32') {
    return new Promise((resolve, reject) => {
      const ps = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::SetFileDropList(@("' + absolutePath.replace(/\\/g, '\\\\') + '"))';
      const proc = spawn('powershell', ['-Command', ps], { windowsHide: true });
      proc.on('close', (code) => code === 0 ? resolve({ success: true }) : reject(new Error('PowerShell failed with code ' + code)));
      proc.on('error', reject);
    });
  }
  throw new Error('Unsupported platform: ' + process.platform);
}

async function openFolder(folderPath) {
  const absolutePath = path.resolve(folderPath);
  if (!fs.existsSync(absolutePath)) throw new Error('Folder not found: ' + absolutePath);
  if (process.platform === 'linux') spawn('xdg-open', [absolutePath], { detached: true, stdio: 'ignore' }).unref();
  else if (process.platform === 'darwin') spawn('open', [absolutePath], { detached: true, stdio: 'ignore' }).unref();
  else if (process.platform === 'win32') spawn('explorer', [absolutePath], { detached: true, stdio: 'ignore' }).unref();
  return { success: true };
}

// --- Native OS dialogs (replace @tauri-apps/plugin-dialog) -----------------
function zenityFile({ multiple = false, directory = false, save = false, defaultPath = null, extensions = [] } = {}) {
  const args = ['--file-selection'];
  if (multiple) args.push('--multiple', '--separator=\n');
  if (directory) args.push('--directory');
  if (save) args.push('--save', '--confirm-overwrite');
  if (defaultPath) args.push('--filename=' + defaultPath);
  // A SINGLE named filter with all the patterns: zenity creates a selectable
  // filter per --file-filter, and with several unnamed filters only the first
  // one was shown (e.g. only *.mp4) unless changed by hand.
  if (extensions.length) {
    args.push('--file-filter=Admitidos | ' + extensions.map(e => '*.' + e).join(' '));
    args.push('--file-filter=Todos los archivos | *');
  } else {
    args.push('--file-filter=Todos los archivos | *');
  }
  return new Promise((resolve, reject) => {
    const proc = spawn('zenity', args, { windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('close', (code) => {
      if (code === 0) resolve(out.trim() ? (multiple ? out.trim().split('\n') : out.trim()) : null);
      else if (code === 1 && !err.trim()) resolve(null); // user cancelled
      else reject(new Error('zenity failed: ' + err));
    });
    proc.on('error', reject);
  });
}

// Windows: PowerShell + WinForms are extremely slow on a cold start (the
// first powershell.exe launch plus Add-Type System.Windows.Forms can take
// several seconds, made far worse by antivirus scanning). We warm both up in
// the background at startup so that the first "Select video" click opens the
// dialog almost immediately instead of after a long pause.
let psWarmedUp = false;
// --- Windows file-dialog capability probe ---------------------------------
// On healthy Windows installs WinForms shows the modern Vista shell dialog
// (IFileDialog). On debloated/"Lite" installs that dialog can be broken: it
// either hangs forever without ever creating a window, or returns Cancel
// instantly (verified on a Win10Lite VM), while the legacy comdlg32 dialog —
// the same code path classic Notepad uses — works fine. This once-per-session
// probe opens a MODERN dialog owned by an off-screen form (so nothing flashes
// on screen), waits a few seconds and checks via EnumWindows whether a real
// dialog window (window class #32770) was actually created, then closes it.
// powershellPick caches the verdict and picks the dialog style accordingly.
let modernDialogProbe = null;

// P/Invoke helper shared by the startup probe and the runtime watcher below:
// finds a visible top-level dialog window (class #32770) of a given PID.
const FD_PROBE_SIG = [
      'using System; using System.Text; using System.Runtime.InteropServices;',
      'public class FDProbe {',
      '  public delegate bool EnumCb(IntPtr h, IntPtr l);',
      '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumCb cb, IntPtr l);',
      '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
      '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
      '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int m);',
      '  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);',
      '  public static IntPtr FindDialog(uint pid) {',
      '    IntPtr found = IntPtr.Zero;',
      '    EnumWindows((h, l) => {',
      '      uint p; GetWindowThreadProcessId(h, out p);',
      '      if (p == pid && IsWindowVisible(h)) {',
      '        var c = new StringBuilder(64); GetClassName(h, c, 64);',
      '        if (c.ToString().StartsWith("#32770")) { found = h; return false; }',
      '      }',
      '      return true;',
      '    }, IntPtr.Zero);',
      '    return found;',
      '  }',
      // Runtime dialog watcher: a System.Threading.Timer fires on a ThreadPool
      // thread, so it keeps ticking even when the UI thread hangs inside a
      // ShowDialog that lost its window (the broken-modern-dialog signature).
      // It reports DLG_UP once a dialog window really exists and DLG_DEAD when
      // an already-seen window is destroyed while the dialog is still open.
      '  static System.Threading.Timer watchTimer;',
      '  static object watchLock = new object();',
      '  static bool seen; static int gone;',
      '  public static void StartWatch(uint pid) {',
      '    watchTimer = new System.Threading.Timer(new System.Threading.TimerCallback(Tick), pid, 2000, 2000);',
      '  }',
      '  static void Tick(object state) {',
      '    lock (watchLock) {',
      '      IntPtr h = FindDialog((uint)state);',
      '      if (h != IntPtr.Zero) {',
      '        if (!seen) { seen = true; Console.Out.WriteLine("DLG_UP"); }',
      '        gone = 0;',
      '      } else if (seen) {',
      // Two consecutive missing ticks (~4 s) so a normal OK/Cancel (window
      // destroyed right before ShowDialog returns) never reads as dead.
      '        gone++;',
      '        if (gone == 2) Console.Out.WriteLine("DLG_DEAD");',
      '      }',
      '    }',
      '  }',
      '}',
].join('\n');

function detectModernFileDialog() {
  if (modernDialogProbe) return modernDialogProbe;
  modernDialogProbe = new Promise((resolve) => {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      "$fdSig = @'\n" + FD_PROBE_SIG + "\n'@",
      'Add-Type -TypeDefinition $fdSig',
      // Off-screen owner: the dialog centers on its owner, so the probe never
      // shows anything on screen even while the dialog window really exists.
      '$owner = New-Object System.Windows.Forms.Form',
      "$owner.StartPosition = 'Manual'",
      '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
      '$owner.ShowInTaskbar = $false',
      '$owner.TopMost = $true',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
      "$dlg.Filter = 'Todos|*.*'",
      '$script:seen = $false',
      '$script:found = $false',
      '$script:tick = 0',
      '$timer = New-Object System.Windows.Forms.Timer',
      '$timer.Interval = 4000',
      '$timer.Add_Tick({',
      '  $script:tick++',
      '  $h = [FDProbe]::FindDialog([uint32]$PID)',
      '  if ($script:tick -eq 1) {',
      // First tick: just remember whether the dialog window was created.
      '    if ($h -ne [IntPtr]::Zero) { $script:seen = $true }',
      '  } else {',
      // Second tick: a dialog that appeared and then vanished while ShowDialog
      // is still running is the broken case (seen on Win10Lite) -> FAIL now.
      '    if ($script:seen -and $h -eq [IntPtr]::Zero) { [Environment]::Exit(2) }',
      '    if ($script:seen -and $h -ne [IntPtr]::Zero) {',
      '      $script:found = $true',
      '      [void][FDProbe]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)', // WM_CLOSE
      '    }',
      '  }',
      '})',
      '$timer.Start()',
      '[void]$dlg.ShowDialog($owner)',
      '$timer.Stop()',
      // If ShowDialog returned before any window was seen (broken installs
      // cancel instantly) this reports FAIL; if it hangs with no window the
      // backend watchdog kills us and the empty output also reads as FAIL.
      "if ($found) { 'PICKER_MODERN_OK' } else { 'PICKER_MODERN_FAIL' }",
    ].join('\n');
    let out = '';
    let proc;
    try {
      proc = spawn('powershell', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
    } catch { resolve(false); return; }
    // The probe only waits for its own timer; anything longer means the
    // modern dialog hung with no window (the broken case we detect for).
    const watchdog = setTimeout(() => { try { proc.kill(); } catch { /* already gone */ } }, 25000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('close', () => {
      clearTimeout(watchdog);
      const ok = out.includes('PICKER_MODERN_OK');
      console.error('[picker] modern file-dialog probe:', ok ? 'modern dialog works' : 'broken -> using legacy dialog');
      resolve(ok);
    });
    proc.on('error', () => { clearTimeout(watchdog); resolve(false); });
  });
  return modernDialogProbe;
}

function warmUpPowerShell() {
  if (psWarmedUp || process.platform !== 'win32') return;
  psWarmedUp = true;
  detectModernFileDialog(); // fire-and-forget: caches which dialog style works
  try {
    spawn('powershell', ['-NoProfile', '-STA', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms'],
      { windowsHide: true, stdio: 'ignore' }).on('error', () => { /* no PS, dialogs will fail fast */ });
  } catch { /* ignore */ }
}
warmUpPowerShell();

// Builds the PowerShell script for one file/folder picker invocation.
// `modern=false` forces the legacy comdlg32 dialog (AutoUpgradeEnabled=$false).
// For modern file dialogs a WinForms timer watches the dialog window: it
// reports DLG_UP on stdout as soon as the #32770 window really exists, and
// DLG_DEAD if an already-seen window is destroyed while ShowDialog is still
// running (the broken-modern-dialog signature seen on debloated systems).
function buildPickScript({ kind, multiple, extensions, defaultPath, modern }) {
  const psKind = kind === 'save' ? 'SaveFileDialog' : kind === 'directory' ? 'FolderBrowserDialog' : 'OpenFileDialog';
  const filter = extensions && extensions.length ? "$dlg.Filter = 'Videos|" + extensions.map(e => '*.' + e).join(';') + "|Todos|*.*'" : '';
  const watcher = modern && kind !== 'directory' ? [
    "$fdSig = @'\n" + FD_PROBE_SIG + "\n'@",
    'Add-Type -TypeDefinition $fdSig',
    '[FDProbe]::StartWatch([uint32]$PID)',
  ] : [];
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    // Hidden owner window marked TopMost: without any owner, a dialog opened
    // from a windowless (GUI-subsystem) process may be denied foreground
    // activation and open BEHIND the browser, where it looks like it never
    // appeared. An owned dialog of a topmost owner always stays on top.
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    `$dlg = New-Object System.Windows.Forms.${psKind === 'FolderBrowserDialog' ? 'FolderBrowserDialog' : 'OpenFileDialog'}`,
    filter,
    // Force the LEGACY (comdlg32) file dialog only when the startup probe
    // found the modern Vista shell dialog broken on this system. comdlg32 is
    // a core system DLL, so this is safe everywhere; it only looks dated.
    // (FolderBrowserDialog has no such property; it already uses the legacy
    // SHBrowseForFolder API.)
    !modern && psKind !== 'FolderBrowserDialog' ? '$dlg.AutoUpgradeEnabled = $false' : '',
    kind === 'save' && defaultPath ? `$dlg.FileName = '${defaultPath.replace(/'/g, "''")}'` : '',
    kind === 'file' && multiple ? '$dlg.Multiselect = $true' : '',
    ...(watcher.length ? watcher : []),
    '$r = $dlg.ShowDialog($owner)',
    '$owner.Dispose()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) {',
    kind === 'directory' ? 'Write-Output $dlg.SelectedPath' : (multiple ? '$dlg.FileNames -join "`n"' : 'Write-Output $dlg.FileName'),
    '}'
  ].filter(Boolean).join('; ');
}

// Runs one picker process and reports what happened:
//   value      - picked path(s) (raw stdout without markers), null on cancel
//   dialogSeen - a modern dialog window actually appeared
//   dead       - modern dialog never appeared or destroyed itself mid-flight
// `expectDialog` enables the "never appeared" runtime watchdog (modern only).
function runPickerProcess(ps, { expectDialog = false } = {}) {
  return new Promise((resolve) => {
    // -STA: WinForms dialogs require a single-threaded apartment (powershell
    // defaults to STA in v3+, but be explicit — ShowDialog in MTA can hang).
    const proc = spawn('powershell', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
    let out = '', err = '';
    let dialogSeen = false, dead = false, finished = false, watchdog = null, appearTimer = null;
    const finish = (r) => {
      if (finished) return;
      finished = true;
      if (watchdog) clearTimeout(watchdog);
      if (appearTimer) clearTimeout(appearTimer);
      resolve(r);
    };
    // Safety watchdog: the dialog is user-interactive and may legitimately
    // stay open for a while, but a dialog that never manages to open (broken
    // Windows install) would otherwise leak a hidden powershell forever.
    watchdog = setTimeout(() => {
      console.error('[powershellPick] timeout after 10 min, killing picker');
      try { proc.kill(); } catch { /* already gone */ }
    }, 10 * 60 * 1000);
    if (expectDialog) {
      // Modern dialogs on broken installs sometimes never create their window
      // while ShowDialog hangs forever. The script prints DLG_UP as soon as
      // the window exists; if that never happens, this picker is dead.
      appearTimer = setTimeout(() => {
        if (!dialogSeen) {
          console.error('[picker] modern dialog never appeared within 20 s, killing picker');
          dead = true;
          try { proc.kill(); } catch { /* already gone */ }
        }
      }, 20000);
    }
    proc.stdout.on('data', (d) => {
      out += d;
      if (!dialogSeen && out.includes('DLG_UP')) {
        dialogSeen = true;
        if (appearTimer) { clearTimeout(appearTimer); appearTimer = null; }
      }
      // The script prints DLG_DEAD once the dialog window has been missing on
      // two consecutive ticks while ShowDialog is still running: it will hang
      // forever, so kill it shortly after (grace for a simultaneous cancel).
      if (!dead && out.includes('DLG_DEAD')) {
        dead = true;
        console.error('[picker] modern dialog window vanished while ShowDialog was running');
        setTimeout(() => { try { proc.kill(); } catch { /* already gone */ } }, 1500);
      }
    });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('close', (code) => {
      // Strip the watcher markers; what remains is the picked path(s).
      const value = out.split(/\r?\n/).filter((l) => l && l !== 'DLG_UP' && l !== 'DLG_DEAD').join('\n').trim();
      // A value means the dialog really completed: DLG_DEAD may have been
      // printed by a tick racing with a normal OK/Cancel, the path wins.
      if (value) finish({ value, dialogSeen, dead: false });
      else if (code === 0 || !err.trim()) finish({ value: null, dialogSeen, dead });
      else { console.error('[powershellPick]', err.trim()); finish({ value: null, dialogSeen, dead }); }
    });
    proc.on('error', (e) => { console.error('[powershellPick] spawn failed:', e); finish({ value: null, dialogSeen, dead }); });
  });
}

async function powershellPick({ kind, multiple, extensions, defaultPath }) {
  // Probe verdict: modern Vista dialog on healthy Windows, legacy comdlg32
  // dialog on installs where the modern one is broken (debloated systems).
  const modern = await detectModernFileDialog();
  const expectDialog = modern && kind !== 'directory';
  const ps = buildPickScript({ kind, multiple, extensions, defaultPath, modern });
  let res = await runPickerProcess(ps, { expectDialog });
  // Runtime proof that the modern dialog is broken on this system even though
  // the startup probe passed (the failure is non-deterministic): remember it
  // for the rest of the session and retry once with the legacy dialog. `dead`
  // covers both failure modes seen on debloated systems: the dialog window
  // never appeared, or it appeared and destroyed itself while ShowDialog hung
  // windowless. In either case the user cannot have cancelled on purpose, so
  // retrying does not risk a double prompt.
  if (expectDialog && (res.dead || !res.dialogSeen)) {
    console.error('[picker] modern dialog failed at runtime -> legacy for the rest of this session');
    modernDialogProbe = Promise.resolve(false);
    const legacyPs = buildPickScript({ kind, multiple, extensions, defaultPath, modern: false });
    res = await runPickerProcess(legacyPs);
  }
  const value = res.value;
  if (value == null) return null;
  return multiple ? value.split(/\r?\n/) : value;
}

async function pickFile(kind, { multiple = false, extensions = [], defaultPath = null } = {}) {
  if (process.platform === 'win32') {
    return powershellPick({ kind, multiple, extensions, defaultPath });
  }
  if (kind === 'directory') return zenityFile({ directory: true });
  if (kind === 'save') return zenityFile({ save: true, defaultPath, extensions });
  return zenityFile({ multiple, extensions });
}

export async function handleCommand(cmd, args = {}) {
  switch (cmd) {
    case 'pong': return { success: true };
    case 'addJob': return { jobId: addJob(args.table) };
    case 'getJobs': return getJobs();
    case 'pauseJob': pauseJob(args.jobId); return { success: true };
    case 'resumeJob': resumeJob(args.jobId); return { success: true };
    case 'cancelJob': cancelJob(args.jobId); return { success: true };
    case 'getStreamId': return registerStream(args.videoPath);
    case 'pauseStream': { try { pauseStream(args.streamId); } catch (e) { console.error('[pauseStream]', e); } return { success: true }; }
    case 'resumeStream': { try { resumeStream(args.streamId); } catch (e) { console.error('[resumeStream]', e); } return { success: true }; }
    case 'getVideoInfo': return getVideoInfo(args.videoPath);
    case 'newFolderNum': return { num: newFolderNum() };
    case 'runFFmpeg': return runCommand(args.folderID, args.command);
    case 'generateCompressionFFmpegCommands': return generateCompressionFFmpegCommands(args.videoInfo, args.userSettings);
    case 'moveProcessedVideos': return moveProcessedVideos(args.videoPaths, args.outputFolder);
    case 'copyFile': return copyFileToClipboard(args.filePath);
    case 'getDownloadsDir': return getDownloadsDir();
    case 'openFolder': return openFolder(args.folderPath);
    case 'openFile': return pickFile('file', { multiple: !!args.multiple, extensions: args.type === 'Video' ? VIDEO_EXTS : [] });
    case 'saveFile': return pickFile('save', { defaultPath: args.name, extensions: args.extensions || [] });
    case 'openDirectory': return pickFile('directory', {});
    case 'readClipboard': {
      // On Linux the clipboard is read with xclip; on Windows with PowerShell
      if (process.platform === 'win32') {
        return new Promise((resolve) => {
          const proc = spawn('powershell', ['-NoProfile', '-Command', 'Get-Clipboard'], { windowsHide: true });
          let out = '';
          proc.stdout.on('data', (d) => { out += d; });
          proc.on('close', () => resolve(out.trim()));
          proc.on('error', () => resolve(null));
        });
      }
      return new Promise((resolve) => {
        const proc = spawn('xclip', ['-selection', 'clipboard', '-o'], { windowsHide: true });
        let out = '';
        proc.stdout.on('data', (d) => { out += d; });
        proc.on('close', (code) => resolve(code === 0 ? out : null));
        proc.on('error', () => resolve(null));
      });
    }
    case 'log_frontend': {
      try {
        const lines = Array.isArray(args.lines) ? args.lines : [String(args.lines)];
        const logFile = path.join(storage.filePath, '..', 'frontend-logs');
        fs.mkdirSync(logFile, { recursive: true });
        fs.appendFileSync(path.join(logFile, new Date().toISOString().slice(0, 10) + '.log'), lines.join('\n') + '\n');
      } catch { /* no bloquear */ }
      return { success: true };
    }
    case 'app_diagnostics': return { ok: true, pid: process.pid, streamPort, platform: process.platform };
    case 'start_backend_once': {
      if (!STARTED) {
        STARTED = true;
        startAll().catch((e) => console.error('startAll fallo:', e));
        return { started: true };
      }
      return { started: false, alreadyStarted: true };
    }
    case 'toolsStatus': {
      const s = toolsStatus();
      return { ready: s.ready, running: s.running };
    }
    case 'startToolsDownload': {
      // Retry button on the downloading screen (and any page that notices the
      // tools are missing). Idempotent: a run in progress is reused.
      const status = toolsStatus();
      if (status.ready) return { ready: true };
      downloadTools()
        .then(() => broadcast('navigate', '/index.html'))
        .catch((e) => {
          console.error('[Backend] La descarga de herramientas fallo:', e);
          broadcast('download-error', { message: (e && e.message) || String(e) });
        });
      return { started: true };
    }
    case 'openPaths': {
      // Open paths arriving via argv / "Open with" / drag onto the icon
      const paths = Array.isArray(args.paths) ? args.paths : [args.path];
      broadcast('open-paths', paths.filter(Boolean));
      return { success: true, count: paths.length };
    }
    default:
      return { success: false, error: `Unknown command: ${cmd}` };
  }
}

const VIDEO_EXTS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'mpg', 'mpeg', 'm4v', '3gp', '3g2', 'ts', 'mts', 'm2ts', 'asf', 'f4v', 'mxf', 'ogv', 'ogm', 'vob', 'dv', 'avif', 'gxf', 'nut', 'ismv', 'ps', 'y4m', 'm2t'];
