import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

// Platform-specific binaries list. Add or change URLs/names per OS.
let binaries;
if (process.platform === 'win32') {
  binaries = [
    {
      // BtbN GPL build: full codec set (libsvtav1, libaom, libx265, ...).
      // The gyan "essentials" build lacks libsvtav1. Must stay .zip (not .7z):
      // Windows tar.exe extracts zip natively but not LZMA/7z.
      url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
      names: ['ffmpeg.exe', 'ffprobe.exe'],
      label: 'ffmpeg / ffprobe',
    },
    {
      // .zip (not .7z): Windows tar.exe cannot extract 7z/LZMA ("LZMA codec is
      // unsupported"); it handles zip natively. mkvtoolnix.download ships both.
      url: 'https://mkvtoolnix.download/windows/releases/94.0/mkvtoolnix-64-bit-94.0.zip',
      names: ['mkvmerge.exe'],
      label: 'mkvmerge',
    },
    {
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
      names: ['yt-dlp.exe'],
      label: 'yt-dlp',
    },
  ];
} else {
  // Fallback (treat as generic/unix): attempt to use static ffmpeg without .exe
  binaries = [
    {
      url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz',
      names: ['ffmpeg', 'ffprobe'],
      label: 'ffmpeg / ffprobe',
    },
    {
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
      names: ['yt-dlp'],
      label: 'yt-dlp',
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

// Folder with the tools packaged inside the app (build-sea.mjs lays them
// out when packaging). Rust passes the root in BERTOGIM_TOOLS because this
// backend lives in the data folder and cannot deduce it on its own; the
// platform subdirectory is added here, matching the packaging layout.
// When missing, `null` and everything is downloaded as before.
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