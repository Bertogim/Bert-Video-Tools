import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';


import {     
    binaries,
    appDataDir,
    outputBaseDir,
    BIN_DIR,
    TMP_DIR,
    OUT_DIR,
    binariesPath,
} from './variables.js';

import SimpleStorage from './storage.js';
const storage = new SimpleStorage('video-tools-config.json');


function stripQuotesFromArgs(args) {
  return args.map(arg => {
    if (typeof arg === 'string') {
      return arg.replace(/"/g, '');
    }
    return arg;
  });
}

// Función para asegurar que la carpeta existe
function ensurePathExists(dirPath) {
  // 1. Validar entrada
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw new Error('La ruta debe ser un string no vacío');
  }

  // 2. Normalizar la ruta (opcional, pero recomendado)
  const normalizedPath = path.normalize(dirPath);

  try {
    // 3. Crear carpeta si no existe (con recursive: true para subcarpetas)
    if (!fs.existsSync(normalizedPath)) {
      fs.mkdirSync(normalizedPath, { recursive: true });
      console.log(`✔ Carpeta creada: ${normalizedPath}`);
    }
    return normalizedPath; // Devuelve la ruta normalizada
  } catch (error) {
    console.error(`✖ Error al crear la carpeta "${normalizedPath}":`, error.message);
    throw error; // Relanza el error para manejo externo
  }
}

// Modificar la función sendMessageToFrontend para soportar ping/pong
import { broadcast } from '../events.js';
function sendMessageToFrontend(action, message) {
  broadcast(action, message);
}

function parseArgsStringToArgv(commandString) {
  const regex = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  return commandString.match(regex) || [];
}

// Función para extraer paths (mejorada para Windows)
function extractPathsFromArgs(args) {
  const inputPaths = [];
  let outputPath = null;

  // Helper: extrae contenido entre comillas dobles, si existe.
  const unquote = (s) => {
    const m = s.match(/^"(.*)"$/);
    return m ? m[1] : s;
  };

  // Primero, recogemos los inputs: cada '-i' seguido de un argumento con comillas.
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-i' && i + 1 < args.length) {
      const candidate = args[i + 1];
      const quotedMatch = candidate.match(/^"(.*)"$/);
      if (quotedMatch) {
        inputPaths.push(unquote(candidate));
        i++; // saltamos el siguiente porque ya lo procesamos como input
      }
    }
  }

  // Luego, buscamos todos los paths entre comillas en orden.
  const allQuoted = [];
  for (const arg of args) {
    const m = arg.match(/^"(.*)"$/);
    if (m) allQuoted.push(m[1]);
  }

  // De los paths entre comillas, el output es el último que no está en inputPaths
  for (let i = allQuoted.length - 1; i >= 0; i--) {
    const candidate = allQuoted[i];
    // Si aparece más veces como input (por ejemplo input y output igual), 
    // preferimos uno que no haya sido ya recogido como input en esa posición.
    if (!inputPaths.includes(candidate) || inputPaths.indexOf(candidate) !== i) {
      outputPath = candidate;
      break;
    }
  }

  // Fallback: si no encontró ninguno distinto, toma el último entre comillas
  if (!outputPath && allQuoted.length) {
    outputPath = allQuoted[allQuoted.length - 1];
  }

  return { inputPaths, outputPath };
}



/**
 * Devuelve el siguiente numero de carpeta de salida y lo incrementa.
 * Antes devolvia `undefined`, lo que rompia a quien lo usara como contador.
 */
function newFolderNum() {
  const current = Number(storage.get('OutputFolderNum'));
  const safe = Number.isFinite(current) ? current : 0;
  storage.set('OutputFolderNum', safe + 1);
  return safe;
}


// runFFmpeg con logs completos y progreso
async function runCommandWithProgress(commandType, args, onProgress = () => { }) {
  const isWindows = process.platform === 'win32';

  // Usar ffmpeg.exe en Windows, ffmpeg en Linux/macOS, pero siempre desde binariesPath
  const ffmpegPath = path.join(
    binariesPath,
    isWindows ? commandType + '.exe' : commandType
  );

  try {
    // Insertar progreso si no está ya: usaremos -progress pipe:1 y también deshabilitamos buffering excesivo
    // FFmpeg manda el progreso a stdout cuando se usa -progress pipe:1
    // Para no romper comandos que ya tengan -progress, chequeamos
    if (!args.includes('-progress')) {
      args.push('-progress', 'pipe:1');
    }

    // 4. Ejecutar FFmpeg con rutas normalizadas
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

      let fullLog = '';
      let progressBuffer = '';

      // FFmpeg manda la mayoría de logs a stderr; progreso estructurado va por stdout con -progress pipe:1
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        fullLog += text;
        // Opcional: también puedes exponer los mensajes crudos al callback si deseas
        onProgress({ type: 'log', raw: text });
      });

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        fullLog += text; // incluir también progreso si quieres
        progressBuffer += text;

        // FFmpeg envía bloques como:
        // key=value\n
        // ...
        // progress=continue\n
        // ...
        // progress=end\n
        // Procesamos por bloques completos
        const parts = progressBuffer.split(/\r?\n/);
        // Si no termina en línea vacía, el último está incompleto: lo dejamos en buffer
        if (progressBuffer.endsWith('\n') || progressBuffer.endsWith('\r')) {
          progressBuffer = '';
        } else {
          progressBuffer = parts.pop() || '';
        }

        // Parsear cada bloque separado por "progress=" como delimitador
        let current = {};
        parts.forEach((line) => {
          if (!line) return;
          const [key, value] = line.split('=');
          if (key) {
            current[key.trim()] = value !== undefined ? value.trim() : '';
          }
        });
        onProgress({ type: 'progress', data: current });

      });

      child.on('error', (err) => {
        reject({
          success: false,
          error: err.message,
          command: `${ffmpegPath} ${args.join(' ')}`
        });
      });

      child.on('close', (code, signal) => {
        const success = code === 0;
        if (success) {
          // último progreso final
          //onProgress({ type: 'progress', data: { progress: 'end' } });
          console.log('[run' + commandType + ']', 'Terminado');
          resolve({
            success: true
          });
        } else {
          reject({
            success: false,
            error: commandType + ` exited with code ${code}${signal ? ` signal ${signal}` : ''}`,
            command: `${ffmpegPath} ${args.join(' ')}`,
            output: fullLog
          });
        }
      });
    });
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function detectMediaCommand(commandString) {
  if (!commandString) return null;

  const normalizedCommand = commandString.trim().toLowerCase();

  if (normalizedCommand.startsWith('ffmpeg')) {
    return 'ffmpeg';
  } else if (normalizedCommand.startsWith('mkvmerge')) {
    return 'mkvmerge';
  }
}
function removeCommandPrefix(commandString) {
  return commandString.replace(/^(ffmpeg|mkvmerge)\s+/i, '');
}

async function runCommand(folderID, command) {
  try {
    // 1. Limpiar y parsear el comando
    const commandType = detectMediaCommand(command);

    const cleanedCommand = removeCommandPrefix(command);
    let args = parseArgsStringToArgv(cleanedCommand);

    // 2. Verificar y normalizar paths
    const { inputPaths, outputPath } = extractPathsFromArgs(args);

    // Primero quitamos las comillas de los args para poder sustituirlos correctamente
    args = stripQuotesFromArgs(args);

    // Normalizar rutas para la plataforma actual: convertir backslashes (Windows) a separador de la plataforma
    const normalizePathForPlatform = (p) => {
      if (!p) return p;
      return path.normalize(p.replace(/\\/g, path.sep));
    };

    const normalizedInputPaths = inputPaths.map(normalizePathForPlatform);
    const normalizedOutputPath = normalizePathForPlatform(outputPath);

    // Reemplazar en los args cualquier ruta detectada por su versión normalizada
    const pathMap = new Map();
    inputPaths.forEach((orig, i) => pathMap.set(orig, normalizedInputPaths[i]));
    if (outputPath) pathMap.set(outputPath, normalizedOutputPath);

    args = args.map(a => (pathMap.get(a) ? pathMap.get(a) : a));

    // Asegurarse de que la carpeta de salida exista (si hay salida detectada)
    if (normalizedOutputPath) {
      await ensurePathExists(path.dirname(normalizedOutputPath));
    }

    // 3. Ejecutar FFmpeg con rutas normalizadas
    await runCommandWithProgress(commandType, args, (event) => {
      if (event.type === 'log') {
        console.log('[' + commandType + ' log]', event.raw);
      } else if (event.type === 'progress') {
        //console.log('[progress update]', event.data);
        // event.data puede incluir: frame, fps, bitrate, total_size, out_time_ms, progress, etc.
        sendMessageToFrontend(commandType + '-progress', { folderID, info: event.data })
      }
    })

    return normalizedOutputPath || outputPath

    /*
    return new Promise((resolve, reject) => {
      execFile(
        ffmpegPath,
        args,
        {
          maxBuffer: 1024 * 1024 * 10
        },
        (error, stdout, stderr) => {
          if (error) {
            console.error('[FFmpeg error]', error, stdout, stderr);
            reject({
              success: false,
              error: stderr || error.message,
              command: `${ffmpegPath} ${args.join(' ')}`
            });
          } else {
            resolve({
              success: true,
              output: stdout || stderr
            });
          }
        }
      );
    });
    */
  } catch (error) {
    return { success: false, error: error.message };
  }
}



export { runCommand, runCommandWithProgress, newFolderNum };