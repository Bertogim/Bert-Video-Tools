import { VideoStreamClient } from '../UtilJS/video-stream-client.js';
import { createVideoFilePicker } from '../UtilJS/video-file-picker.js';

// Función auxiliar para parsear tiempo flexible a segundos
function parseTimeToSeconds(timeStr) {
    const parts = timeStr.split(':').map(Number);

    if (parts.some(isNaN)) return null;

    if (parts.length === 3) {
        // HH:MM:SS
        const [h, m, s] = parts;
        if (m >= 60 || s >= 60) return null;
        return h * 3600 + m * 60 + s;
    } else if (parts.length === 2) {
        // MM:SS
        const [m, s] = parts;
        if (s >= 60) return null;
        return m * 60 + s;
    } else if (parts.length === 1) {
        // Solo segundos
        return parts[0];
    }

    return null;
}

// Validador de rangos (ej: "00:05:00-00:07:30" o "5:00-6:00")
function validateCutRange(input) {
    if (!input.trim()) return true; // vacío = válido

    const [startStr, endStr] = input.split('-');
    if (!startStr || !endStr) return false;

    const start = parseTimeToSeconds(startStr.trim());
    const end = parseTimeToSeconds(endStr.trim());

    if (start === null || end === null) return false;
    if (start >= end) return false;

    return true;
}

// Ejemplo de uso con el input
document.addEventListener("DOMContentLoaded", () => {
    const cutRangeInput = document.getElementById("cutRange");

    cutRangeInput.addEventListener("input", () => {
        const value = cutRangeInput.value;
        if (validateCutRange(value)) {
            cutRangeInput.style.borderColor = "green";
        } else {
            cutRangeInput.style.borderColor = "red";
        }
    });
});










let videoInfo = null;
let currentResult = null;
let publicUserSettings = null;
// Función para obtener el valor seleccionado
function getSelectedFormatValue() {
    return document.getElementById('formatValue').getAttribute('value') || null;
}

async function updateSettings() {
    if (videoInfo !== null) {
        // Obtener valores actuales
        const objectiveMB = parseInt(document.getElementById('objectiveMB').value);
        const cutRange = document.getElementById('cutRange').value;
        const processingSpeed = document.getElementById('processingSpeed').value;
        const resolution = document.getElementById('resolution').value;
        const audioQuality = document.getElementById('audioQuality').value;
        let audioPriority, audioStereo;

        if (audioQuality === 'auto') {
            const sourceAudioBitrate = (videoInfo.audioBitrate || 0) / 1000;
            audioStereo = sourceAudioBitrate >= 64;
            audioPriority = false;
        } else {
            audioPriority = audioQuality === 'high';
            audioStereo = audioQuality === 'medium' || audioQuality === 'high';
        }
        const format = getSelectedFormatValue();
        const doublePass = document.getElementById('doublePass').value;

        // Actualizar recomendaciones
        const bitrateRec = document.getElementById('bitrateRecomendation');
        const resolutionRec = document.getElementById('resolutionRecomendation');

        // Calcular valores dinámicos (simulado)

        const userSettings = {
            objectiveMB: objectiveMB,
            cutRange: cutRange,
            processingSpeed: processingSpeed === "auto" ? null : processingSpeed,
            resolution: resolution === "auto" ? null : resolution,
            audioIsPriority: audioPriority,
            audioIsStereo: audioStereo,
            outputFormat: format, // 'webm' | 'mp4' | 'hevc' | 'av1'
            doublePass: doublePass // 'disabled' | 'si' | 'auto'
        };

        publicUserSettings = userSettings;

        const result = await window.backendBridge.generateCompressionFFmpegCommands(videoInfo, userSettings);
        currentResult = result;
        console.log(result);
        const resultSettings = result.settings


        // Actualizar UI
        const codecNames = {
            'webmSVT-Av1': 'AV1 (SVT-AV1) + Opus',
            'webm': 'VP9 + Opus',
            'webmAv1NVIDIA': 'AV1 (NVIDIA) + Opus',
            'webmAv1Intel': 'AV1 (Intel) + Opus',
            'webmAv1AMD': 'AV1 (AMD) + Opus',
            'mp4': 'H.264 + AAC',
            'mp4Hevc': 'H.265 HEVC + AAC',
            'mp4HevcNVIDIA': 'H.265 HEVC (NVIDIA) + AAC',
            'av1': 'AV1 + Opus (MKV)'
        };
        const codecDisplay = codecNames[resultSettings.outputFormat] || resultSettings.outputFormat;
        const codecLabel = format ? codecDisplay : codecDisplay + ' (auto)';
        document.getElementById('calcCodec').textContent = codecLabel;
        document.getElementById('calcVideoBitrate').textContent = resultSettings.videoBitrate;
        document.getElementById('calcAudioBitrate').textContent = resultSettings.audioBitrate;
        document.getElementById('calcAudioChannels').textContent = audioStereo ? 'Stereo' : 'Mono';
        document.getElementById('calcResolution').textContent = resultSettings.resolution;
        document.getElementById('calcSegments').textContent = resultSettings.numSegments;
        document.getElementById('calcProcessingSpeed').textContent = resultSettings.processingSpeed;

        // Display double pass
        const calcDoublePassEl = document.getElementById('calcDoublePass');
        const doublePassEl = document.getElementById('doublePass');
        const calculatedDoublePass = resultSettings.doublePass;
        if (doublePassEl.value === 'auto') {
            calcDoublePassEl.textContent = calculatedDoublePass ? 'Calculado: Sí' : 'Calculado: No';
        } else if (doublePassEl.value === 'si') {
            calcDoublePassEl.textContent = calculatedDoublePass ? 'Sí' : 'No (incompatible)';
        } else {
            calcDoublePassEl.textContent = 'No';
        }
    }
}

// Video file picker using shared utility
createVideoFilePicker({
    triggerElement: document.getElementById('videoInput'),
    videoElement: document.getElementById('uploadedVideo'),
    filenameElement: document.getElementById('fname'),
    onVideoLoaded: async ({ filePath, videoInfo: info }) => {
        videoInfo = info;
        updateSettings();

        const videoDuration = info.duration;
        const videoSize = info.size;

        document.getElementById('compressButton').disabled = false;
        document.getElementById('infoDiv').style.display = 'flex';
        document.getElementById('size').textContent = 'Size: ' + Math.floor(videoSize / 1000000 * 100) / 100 + 'MB';
        document.getElementById('size').setAttribute("es-translation", 'Tamaño: ' + Math.floor(videoSize / 1000000 * 100) / 100 + 'MB');
        document.getElementById('duration').textContent = 'Duration: ' + Math.floor(videoDuration) + 's';
        document.getElementById('duration').setAttribute("es-translation", 'Duracion: ' + Math.floor(videoDuration) + 's');
    },
    onError: (err) => {
        console.error('Error loading video:', err);
        document.getElementById('fname').textContent = 'Error loading file';
    }
});



// Obtener idioma con fallback
function getCurrentLanguage() {
    return localStorage.getItem('selectedLanguage') || 'en';
}

// Mensajes de error extendidos
const messages = {
    videoInputMissing: {
        en: 'Please upload a video.',
        es: 'Por favor, sube un video.'
    },
    durationMissing: {
        en: 'Please enter the video duration.',
        es: 'Por favor, introduce la duración del video.'
    },
    invalidTargetSize: {
        en: 'Please enter a valid target size in MB.',
        es: 'Por favor, introduce un tamaño objetivo válido en MB.'
    },
    ffmpegError: {
        en: 'Error: please check the format or ensure the video is valid.',
        es: 'Error: Por favor checkea el formato o asegúrate de que el video sea válido.'
    },
    part: {
        en: 'Part ',
        es: 'Parte '
    },
    progress: {
        en: 'Progreso',
        es: 'Progress'
    },
    speed: {
        en: 'Speed: ',
        es: 'Velocidad: '
    }
};
function getTranslatedMessage(key) {
    const lang = getCurrentLanguage();
    return (messages[key] && messages[key][lang]) || messages[key]?.en || 'Error';
}
async function tryAddVideoWithRetries(file, videoPart, title, separator, attempt = 1) {
    try {
        // Comprobar si el video es válido usando ffprobe (local y muy rápido)
        const info = await window.backendBridge.getVideoInfo(file);
        const isValid = info && info.duration > 0 && info.size > 0;

        if (!isValid) throw new Error("Invalid video file");

        const videoFile = await window.backendBridge.localPathToUrl(file);

        // Video válido: añadirlo
        addVideo(videoFile, file, videoPart, title, separator);

    } catch (e) {
        console.warn(`Attempt ${attempt} failed for ${file}:`, e);

        if (attempt < 5) {
            await new Promise(r => setTimeout(r, 200 * attempt));
            return tryAddVideoWithRetries(file, videoPart, title, separator, attempt + 1);
        } else {
            console.error('addVideo failed after max attempts or unretriable error:', e);
            fallbackAddVideo(videoPart);
        }
    }
}
function timeStringToSeconds(timeStr) {
    const parts = timeStr.split(':'); // ["HH", "MM", "SS.ssssss"]
    if (parts.length !== 3) return 0;

    const hours = parseFloat(parts[0]);
    const minutes = parseFloat(parts[1]);
    const seconds = parseFloat(parts[2]);

    return hours * 3600 + minutes * 60 + seconds;
}

import { VscodePartsWidget } from '/UtilJS/loading-bars.js';

document.getElementById('previewButton').addEventListener('click', async () => {
    if (currentResult !== null) {
        const LocalCurrentResult = currentResult
        await updateSettings();
        console.log("Sending preview command")
        const ID = LocalCurrentResult.id
        const loadingContainer = document.getElementById('progress-container');
        const loadingWidget = new VscodePartsWidget(loadingContainer);
        const previewPart = loadingWidget.addPart("Cargando...", 0);

        let finished = false;
        let lastPercent = 0;

        // 1. Crear una función listener separada
        function handleFFmpegProgress(data) {
            if (data.folderID === ID && finished === false) {
                console.log('[Progreso FFmpeg]', data);
                const TotalSeconds = 10; // asegúrate de convertir a número

                const ElapsedSeconds = timeStringToSeconds(data.info.out_time); //"00:00:09.966667"

                if (ElapsedSeconds != "N/A" && data.info.speed != "N/A") {

                    let percent = 0;
                    if (TotalSeconds > 0) {
                        percent = (ElapsedSeconds / TotalSeconds) * 100;
                        percent = Math.min(percent, 100);  // limitar a 100%
                    }
                    percent = Math.max(percent, lastPercent);
                    lastPercent = percent;
                    const formattedPercent = percent.toFixed(1); // Ej: "47.5"

                    // Aquí puedes actualizar UI, barra de progreso, etc.
                    loadingWidget.updatePart(previewPart, percent, getTranslatedMessage("speed") + data.info.speed + " / " + formattedPercent + "%");
                }
            }
        }


        // 2. Conectar el listener ANTES del await
        const unlisten = window.backendReceiver.onFFmpegProgress(ID, handleFFmpegProgress);
        try {
            // 3. Ejecutar FFmpeg
            console.log("q0")

            const ffmpegResult = await window.backendBridge.runFFmpeg(ID, LocalCurrentResult.previewCommand.command);
            if (ffmpegResult && ffmpegResult.success === false) {
                throw new Error(ffmpegResult.error || 'FFmpeg failed');
            }
            console.log("q1")
        } catch (err) {
            console.error('FFmpeg failed:', err);
            alert(getTranslatedMessage('ffmpegError'));
            finished = true;
            if (unlistenFn) { unlistenFn(); unlistenFn = null; }
            return;
        }

        console.log("q2")

        finished = true;
        unlisten();
        console.log("q3")

        document.getElementById('output-container').style.display = 'block';
        document.getElementById('output-container').innerHTML = "";
        loadingContainer.innerHTML = "";

        await tryAddVideoWithRetries(LocalCurrentResult.previewCommand.outputFile, 1);
        //addVideo(currentResult.previewCommand.outputFile, 1)
    }
});

document.getElementById('compressButton').addEventListener('click', async () => {
    if (currentResult !== null) {
        const LocalCurrentResult = currentResult
        console.log("Current result:", LocalCurrentResult);
        await updateSettings();
        console.log("Sending commands")
        const ID = LocalCurrentResult.id
        const loadingContainer = document.getElementById('progress-container');
        const loadingWidget = new VscodePartsWidget(loadingContainer);
        const previewPart = loadingWidget.addPart("Cargando...", 0);

        let finished = false;
        let lastPercent = 0;

        // 1. Crear una función listener separada
        function handleFFmpegProgress(data) {
            if (data.folderID === ID && finished === false) {
                console.log('[Progreso FFmpeg]', data);

                if (data.info.progress === 'end') {
                    finished = true;
                    unlisten();

                    document.getElementById('output-container').style.display = 'block';
                    document.getElementById('output-container').innerHTML = "";
                    loadingContainer.innerHTML = "";

                    tryAddVideoWithRetries(LocalCurrentResult.settings.finalOutput, 1);
                    return;
                }

                const TotalSeconds = 10; // asegúrate de convertir a número

                const ElapsedSeconds = timeStringToSeconds(data.info.out_time); //"00:00:09.966667"

                if (ElapsedSeconds != "N/A" && data.info.speed != "N/A") {

                    let percent = 0;
                    if (TotalSeconds > 0) {
                        percent = (ElapsedSeconds / TotalSeconds) * 100;
                        percent = Math.min(percent, 100);  // limitar a 100%
                    }
                    percent = Math.max(percent, lastPercent);
                    lastPercent = percent;
                    const formattedPercent = percent.toFixed(1); // Ej: "47.5"

                    // Aquí puedes actualizar UI, barra de progreso, etc.
                    loadingWidget.updatePart(previewPart, percent, getTranslatedMessage("speed") + data.info.speed + " / " + formattedPercent + "%");
                }
            }
        }


        // 2. Conectar el listener ANTES del await
        const unlisten = window.backendReceiver.onFFmpegProgress(ID, handleFFmpegProgress);
        try {
            // 3. Ejecutar FFmpeg
            console.log("q0")

            await window.backendBridge.addJob(LocalCurrentResult);
            console.log("q1")
        } catch (err) {
            console.error('FFmpeg failed:', err);
            alert(getTranslatedMessage('ffmpegError'));
        }

        console.log("q2")
        console.log("q3")
    }
});


function obtainFileNameFromPath(ruta) {
    const parts = ruta.split(/[/\\]/);
    return parts.pop();
}
let videoParts = 1;
async function addVideo(videoURL, originalPath, videoPart, title, separator) {
    // Crear un div para el archivo y su contenido
    const videoDiv = document.createElement('div');
    videoDiv.id = 'output-video';

    const downloadButtons = `
                <div class="download-buttons">
                    <button id="saveInButton" es-translation="Guardar en...">Save in...</button>
                    <button id="saveLastButton" es-translation="Guardar en ultimo sitio">Save in th last place</button>
                    <button id="copyButton" es-translation="Copiar">Copy</button>
                    <button id="openFolderButton" style="display:none" es-translation="Abrir carpeta contenedora">Open containing folder</button>
                </div>
            `;
    /*
                // Determinar el contenido del div basado en el tipo de archivo
                if (mimeType.startsWith('video/')) {
                    // Si es un video
                    // */
    videoDiv.innerHTML = `
                <video id="outputVideo" style="display: block" controls></video>
                ${downloadButtons}
                <div id="infoDivOutput">
                    <p id="sizeOutput"></p>
                    <p id="durationOutput"></p>
                </div>
                `;
    /*} else if (mimeType.startsWith('audio/')) {
        // Si es un audio
        videoDiv.innerHTML = `
            ${downloadButtons}
            <audio id="outputAudio" controls src="./${videoURL}"></audio>
            <div id="infoDivOutput">
                <p id="sizeOutput"></p>
                <p id="durationOutput"></p>
            </div>
        `;
    } else if (mimeType.startsWith('image/')) {
        // Si es una imagen
        videoDiv.innerHTML = `
            ${downloadButtons}
            <img id="outputImage" src="./${videoURL}" alt="${fileName}" style="max-width: 100%; height: auto;">
            <div id="infoDivOutput">
                <p id="sizeOutput"></p>
            </div>
        `;
    } else {
        // Si es un tipo desconocido
        videoDiv.innerHTML = `
            <a id="downloadButton" download="${fileName}" es-translation="Descargar">Download</a>
            <p>Unsupported file type: ${fileExtension}</p>
        `;
    }*/

    const localCurrentPart = videoPart + 1

    if (videoParts !== 1) {
        if (previewing == false) {
            if (videoParts !== (localCurrentPart)) {
                videoDiv.insertAdjacentHTML("beforeend", '<hr class="videoSeparator">');
            }
            videoDiv.insertAdjacentHTML("afterbegin", `<h2>Parte ${(localCurrentPart).toString()}</h2>`);
        }
    }

    if (title !== null && title !== undefined) {
        videoDiv.insertAdjacentHTML("afterbegin", `<h2>${title}</h2>`);
    }
    if (separator === true) {
        videoDiv.insertAdjacentHTML("afterbegin", '<hr class="videoSeparator">');
    }

    const saveInButton = videoDiv.querySelector('#saveInButton');
    const saveLastButton = videoDiv.querySelector('#saveLastButton');
    const copyButton = videoDiv.querySelector('#copyButton');
    const openFolderButton = videoDiv.querySelector('#openFolderButton');

    const fileName = obtainFileNameFromPath(originalPath);
    const fileExtension = originalPath.split('.').pop();
    console.log("File name: " + fileName);
    console.log("File extension: " + fileExtension);

    let currentPath = originalPath;

    function flashButton(btn, text, duration = 5000) {
        if (btn._flashTimeout) clearTimeout(btn._flashTimeout);
        const savedOriginal = btn._savedOriginal || btn.textContent;
        btn._savedOriginal = savedOriginal;
        btn.textContent = text;
        btn.disabled = true;
        btn._flashTimeout = setTimeout(() => {
            btn.textContent = btn._savedOriginal;
            btn.disabled = false;
            delete btn._flashTimeout;
            delete btn._savedOriginal;
        }, duration);
    }

    function onFileSaved(destFolder, newPath) {
        currentPath = newPath;
        saveInButton.style.display = 'none';
        saveLastButton.style.display = 'none';
        openFolderButton.style.display = '';
        openFolderButton.addEventListener('click', () => {
            window.backendBridge.openFolder(destFolder);
        });
        outputVideoClient.loadVideo(newPath);
    }

    saveInButton.addEventListener('click', async () => {
        const destFolder = await window.backendBridge.openDirectory();
        if (destFolder) {
            console.log(`Selected folder: ${destFolder}`);
            try { await window.backendBridge.moveProcessedVideos([originalPath], destFolder); } catch (e) { console.error('Move failed:', e); }
            localStorage.setItem('lastSavePath', destFolder);
            const newPath = destFolder + '/' + fileName;
            onFileSaved(destFolder, newPath);
        }
    });

    {
        const lastSavePath = localStorage.getItem('lastSavePath');
        let displayName = 'Downloads';
        if (lastSavePath) {
            displayName = lastSavePath.split('/').pop() || lastSavePath;
        }
        saveLastButton.setAttribute("es-translation", 'Guardar en ' + displayName);
        saveLastButton.textContent = 'Save in ' + displayName;
        saveLastButton.addEventListener('click', async () => {
            let destFolder = localStorage.getItem('lastSavePath');
            if (!destFolder) {
                destFolder = await window.backendBridge.getDownloadsDir();
            }
            if (destFolder) {
                try { await window.backendBridge.moveProcessedVideos([originalPath], destFolder); } catch (e) { console.error('Move failed:', e); }
                const newPath = destFolder + '/' + fileName;
                onFileSaved(destFolder, newPath);
            }
        });
    }

    copyButton.addEventListener('click', async () => {
        try {
            const result = await window.backendBridge.copyFile(currentPath);
            if (result && result.success) {
                flashButton(copyButton, 'Copiado!');
            } else {
                flashButton(copyButton, 'Error');
            }
        } catch (err) {
            flashButton(copyButton, 'Error');
        }
    });

    // Agregar el div al contenedor de salida
    document.getElementById('output-container').appendChild(videoDiv);

    // Actualizar el elemento de video y botón de descarga
    const outputVideo = videoDiv.querySelector('#outputVideo');
    outputVideo.style.display = 'block';
    const outputVideoClient = new VideoStreamClient(outputVideo);
    outputVideoClient.loadVideo(originalPath); //await

    // Actualizar el contenedor de salida
    const localVideoInfo = await window.backendBridge.getVideoInfo(originalPath);

    const videoDuration = localVideoInfo.duration;
    const totalFrames = localVideoInfo.totalFrames;
    const videoSize = localVideoInfo.size;

    videoDiv.querySelector('#sizeOutput').textContent = 'Size: ' + Math.floor(videoSize / 1000000 * 100) / 100 + 'MB'
    videoDiv.querySelector('#sizeOutput').setAttribute("es-translation", 'Tamaño: ' + Math.floor(videoSize / 1000000 * 100) / 100 + 'MB');
    videoDiv.querySelector('#durationOutput').textContent = 'Duration: ' + Math.floor(videoDuration) + 's'
    videoDiv.querySelector('#durationOutput').setAttribute("es-translation", 'Duracion: ' + Math.floor(videoDuration) + 's');
}


















async function previewAllFormats(videoInfo) {
    if (!videoInfo) return;
    const formats = [
        { id: "mp4", name: "1. MP4 (H.264 + AAC)" },
        { id: "mp4Hevc", name: "2. MP4 (H.265 HEVC + AAC)" },
        { id: "mp4HevcNVIDIA", name: "3. MP4 (H.265 HEVC + AAC) / GPU NVIDIA Accel" },
        { id: "webmSVT-Av1", name: "1. WebM (AV1 + Opus) (SVT-AV1)" },
        { id: "webm", name: "2. WebM (VP9 + Opus)" },
        //{ id: "webmAv1",      name: "WebM (AV1 generic)" },
        { id: "webmAv1NVIDIA", name: "3. WebM (AV1 + Opus) / GPU NVIDIA Accel: RTX 40+" },
        { id: "webmAv1Intel", name: "4. WebM (AV1 + Opus) / CPU Intel Accel: INTEL with iGPU" },
        { id: "webmAv1AMD", name: "5. WebM (AV1 + Opus) / GPU AMD Accel: RX 7000+" },
    ];


    const loadingContainer = document.getElementById('progress-container');
    loadingContainer.innerHTML = "";
    const loadingWidget = new VscodePartsWidget(loadingContainer);

    // Crear todas las barras por adelantado
    const partIds = formats.map(f => loadingWidget.addPart(`Formato: ${f.name}`, 0));

    let startPreviewTime = null;
    let firstVideoAdded = false;

    const outputContainer = document.getElementById('output-container');
    outputContainer.innerHTML = ""; // Limpiar antes de añadir nuevos videos

    await updateSettings();

    const currentSettings = publicUserSettings;

    const lastPercents = new Array(formats.length).fill(0);
    for (let i = 0; i < formats.length; i++) {
        console.log(`▶ Probando formato: ${formats[i].name}`);

        let userSettings = currentSettings || {};
        console.log(userSettings)

        userSettings.PreviewStartTime = startPreviewTime || null;
        userSettings.outputFormat = formats[i].id; // Establecer el formato actual
        console.log(userSettings)

        const formatStartTime = performance.now(); // <-- Tiempo de inicio del formato

        let unlistenFn = null;

        try {
            const result = await window.backendBridge.generateCompressionFFmpegCommands(videoInfo, userSettings);

            if (i === 0 && result.previewCommand?.startPreviewTime != null) {
                startPreviewTime = result.previewCommand.startPreviewTime;
            }

            if (i > 0 && startPreviewTime != null) {
                result.settings.startPreviewTime = startPreviewTime;
            }

            const ID = result.id;
            let finished = false;

            function handleFFmpegProgress(data) {
                console.log('[Progreso FFmpeg]', data);
                if (data.folderID === ID && !finished) {
                    const totalSeconds = 10;
                    const elapsedSeconds = timeStringToSeconds(data.info.out_time);
                    if (elapsedSeconds !== "N/A" && data.info.speed !== "N/A") {
                        let percent = Math.min((elapsedSeconds / totalSeconds) * 100, 100);
                        percent = Math.max(percent, lastPercents[i]);
                        lastPercents[i] = percent;
                        loadingWidget.updatePart(
                            partIds[i],
                            percent,
                            `Velocidad: ${data.info.speed} / ${percent.toFixed(1)}%`
                        );
                    }
                }
            }

            unlistenFn = window.backendReceiver.onFFmpegProgress(ID, handleFFmpegProgress);



            const ffmpegResult = await window.backendBridge.runFFmpeg(ID, result.previewCommand.command);
            if (ffmpegResult && ffmpegResult.success === false) {
                throw new Error(ffmpegResult.error || 'FFmpeg failed');
            }
            finished = true;
            if (unlistenFn) { unlistenFn(); unlistenFn = null; }
            outputContainer.style.display = "block";

            let separator = true;
            if (i === 0) {
                separator = false;
            }

            // Añadir video usando tu función con reintentos
            const added = await tryAddVideoWithRetries(result.previewCommand.outputFile, 1, formats[i].name, separator);

            if (added && !firstVideoAdded) {
                firstVideoAdded = true;
            }

            // Calcular tiempo transcurrido
            const formatEndTime = performance.now();
            const elapsedSeconds = ((formatEndTime - formatStartTime) / 1000).toFixed(1);

            // Marcar barra completa al finalizar con tiempo
            loadingWidget.updatePart(partIds[i], 100, `✅ Listo en ${elapsedSeconds}s: ${formats[i].name}`);

        } catch (err) {
            console.warn(`⚠ Error con formato ${formats[i].name}:`, err);
            loadingWidget.updatePart(partIds[i], 100, "❌ Error / No compatible");
            if (unlistenFn) { unlistenFn(); unlistenFn = null; }
            continue;
        }
    }
}


// Evento para el botón de "PREVIEW ALL FORMATS"
document.getElementById('previewAll').addEventListener('click', async () => {
    if (!videoInfo) {
        alert(getTranslatedMessage("videoInputMissing"));
        return;
    }
    await previewAllFormats(videoInfo);
});


















document.addEventListener('DOMContentLoaded', () => {
    const dropdownButton = document.querySelector('.settings-dropdown-button');
    const dropdownContent = document.querySelector('.settings-dropdown-content');

    dropdownButton.addEventListener('click', () => {
        dropdownContent.style.display = dropdownContent.style.display === 'block' ? 'none' : 'block';
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.settings-dropdown')) {
            dropdownContent.style.display = 'none';
        }
    });

    document.querySelectorAll('.settings-dropdown-content .option').forEach(opt => {
        opt.addEventListener('click', () => {
            dropdownButton.innerHTML = opt.innerHTML;
            dropdownContent.style.display = 'none';
            document.getElementById('formatValue').setAttribute('value', opt.getAttribute("value"));
            updateSettings();
        });
    });

    const advancedToggle = document.getElementById('advancedToggle');
    const advancedContent = document.getElementById('advancedContent');
    advancedToggle.addEventListener('click', () => {
        const visible = advancedContent.style.display === 'block';
        advancedContent.style.display = visible ? 'none' : 'block';
        advancedToggle.innerHTML = (visible ? '▶ ' : '▼ ') + (advancedToggle.textContent.includes('Opciones') ? 'Opciones avanzadas' : 'Advanced options');
    });

    // Selecciona todos los inputs con la clase 'settings-input'
    const inputs = document.querySelectorAll('.settings-input');

    // Agrega un listener de cambio a cada uno
    inputs.forEach(input => {
        input.addEventListener('change', updateSettings);

    });

    const objectiveMBInput = document.getElementById('objectiveMB');
    const objectiveMBBox = document.getElementById('objectiveMBbox');
    objectiveMBBox.style.borderColor = 'red';

    if (objectiveMBInput) {
        objectiveMBInput.addEventListener('input', () => {
            const value = objectiveMBInput.value.trim();
            if (value && !isNaN(value) && parseInt(value) > 0) {
                objectiveMBBox.style.borderColor = 'green';
            } else {
                objectiveMBBox.style.borderColor = 'red';
            }
        });
    }
});


document.querySelectorAll('.compatibility').forEach(icon => {
    const tooltip = document.createElement('div');
    tooltip.className = 'tooltip';
    tooltip.innerHTML = icon.dataset.tooltip;
    icon.appendChild(tooltip);

    icon.addEventListener('mouseenter', () => {
        tooltip.style.display = 'block';
    });
    icon.addEventListener('mouseleave', () => {
        tooltip.style.display = 'none';
    });
});


// Inicializar
document.addEventListener('DOMContentLoaded', updateSettings);
