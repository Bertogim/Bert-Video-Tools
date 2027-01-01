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
      const proc = spawn('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list']);
      proc.stdin.write('file://' + absolutePath);
      proc.stdin.end();
      proc.on('close', (code) => code === 0 ? resolve({ success: true }) : reject(new Error('xclip failed with code ' + code)));
      proc.on('error', (err) => reject(new Error('xclip not available: ' + err.message)));
    });
  } else if (process.platform === 'darwin') {
    return new Promise((resolve, reject) => {
      const proc = spawn('osascript', ['-e', 'set the clipboard to (POSIX file "' + absolutePath + '")']);
      proc.on('close', (code) => code === 0 ? resolve({ success: true }) : reject(new Error('osascript failed with code ' + code)));
      proc.on('error', reject);
    });
  } else if (process.platform === 'win32') {
    return new Promise((resolve, reject) => {
      const ps = 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::SetFileDropList(@("' + absolutePath.replace(/\\/g, '\\\\') + '"))';
      const proc = spawn('powershell', ['-Command', ps]);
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
    const proc = spawn('zenity', args);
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

function powershellPick({ kind, multiple, extensions, defaultPath }) {
  const psKind = kind === 'save' ? 'SaveFileDialog' : kind === 'directory' ? 'FolderBrowserDialog' : 'OpenFileDialog';
  const filter = extensions && extensions.length ? "$dlg.Filter = 'Videos|" + extensions.map(e => '*.' + e).join(';') + "|Todos|*.*'" : '';
  const ps = [
    'Add-Type -AssemblyName System.Windows.Forms',
    `$dlg = New-Object System.Windows.Forms.${psKind === 'FolderBrowserDialog' ? 'FolderBrowserDialog' : 'OpenFileDialog'}`,
    filter,
    kind === 'save' && defaultPath ? `$dlg.FileName = '${defaultPath.replace(/'/g, "''")}'` : '',
    kind === 'file' && multiple ? '$dlg.Multiselect = $true' : '',
    'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
    kind === 'directory' ? 'Write-Output $dlg.SelectedPath' : (multiple ? '$dlg.FileNames -join "`n"' : 'Write-Output $dlg.FileName'),
    '}'
  ].filter(Boolean).join('; ');
  return new Promise((resolve, reject) => {
    const proc = spawn('powershell', ['-NoProfile', '-Command', ps]);
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('close', (code) => resolve(out.trim() ? (multiple ? out.trim().split(/\r?\n/) : out.trim()) : null));
    proc.on('error', reject);
  });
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
          const proc = spawn('powershell', ['-NoProfile', '-Command', 'Get-Clipboard']);
          let out = '';
          proc.stdout.on('data', (d) => { out += d; });
          proc.on('close', () => resolve(out.trim()));
          proc.on('error', () => resolve(null));
        });
      }
      return new Promise((resolve) => {
        const proc = spawn('xclip', ['-selection', 'clipboard', '-o']);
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
