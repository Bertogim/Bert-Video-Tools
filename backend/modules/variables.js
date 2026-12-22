import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

// Platform-specific binaries list. Add or change URLs/names per OS.
let binaries;
if (process.platform === 'win32') {
  binaries = [
    {
      url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-git-full.7z',
      names: ['ffmpeg.exe', 'ffprobe.exe'],
    },
    {
      url: 'https://mkvtoolnix.download/windows/releases/94.0/mkvtoolnix-64-bit-94.0.7z',
      names: ['mkvmerge.exe'],
    },
    {
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
      names: ['yt-dlp.exe'],
    },
  ];
} else {
  // Fallback (treat as generic/unix): attempt to use static ffmpeg without .exe
  binaries = [
    {
      url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz',
      names: ['ffmpeg', 'ffprobe'],
    },
    {
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
      names: ['yt-dlp'],
    },
  ];
}
const APPDATA_NAME = "bertogim-video-tools"

const userHome = os.homedir();
let appDataDir;

if (process.platform === 'win32') {
  appDataDir = path.join(process.env.APPDATA, APPDATA_NAME, "Video");
} else if (process.platform === 'darwin') {
  appDataDir = path.join(userHome, 'Library', 'Application Support', APPDATA_NAME, "Video");
} else {
  // Linux
  appDataDir = path.join(userHome, '.local', 'share', APPDATA_NAME, "Video");
}
const BIN_DIR = path.join(appDataDir, 'tools');
const TMP_DIR = path.join(appDataDir, 'tmp');
const OUT_DIR = path.join(appDataDir, 'Output');
const binariesPath = BIN_DIR;
const outputBaseDir = path.join(appDataDir, 'Output');

// Carpeta con las herramientas empaquetadas dentro de la app (las organiza
// build-sea.mjs al empaquetar). Rust pasa la raiz en BERTOGIM_TOOLS porque
// este backend vive en la carpeta de datos y no puede deducirla solo; aqui se
// le anade el subdirectorio de la plataforma, que es como las organiza el
// empaquetado.
// Si no existe, `null` y todo se descarga como antes.
const TOOLS_OS_KEY =
  process.platform === 'win32'
    ? 'windows'
    : process.platform === 'darwin'
      ? 'darwin'
      : 'linux';

const BUNDLED_TOOLS_DIR = process.env.BERTOGIM_TOOLS
  ? path.join(process.env.BERTOGIM_TOOLS, TOOLS_OS_KEY)
  : null;

export {
    binaries,
    appDataDir,
    outputBaseDir,
    BIN_DIR,
    TMP_DIR,
    OUT_DIR,
    binariesPath,
    BUNDLED_TOOLS_DIR,
};