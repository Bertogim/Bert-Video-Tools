import { VideoStreamClient } from '../UtilJS/video-stream-client.js';
import { createVideoFilePicker } from '../UtilJS/video-file-picker.js';

// Helper to parse flexible time formats into seconds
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
        // Seconds only
        return parts[0];
    }

    return null;
}

// Validador de rangos (ej: "00:05:00-00:07:30" o "5:00-6:00")
function validateCutRange(input) {
    if (!input.trim()) return true; // empty = valid

    const [startStr, endStr] = input.split('-');
    if (!startStr || !endStr) return false;

    const start = parseTimeToSeconds(startStr.trim());
    const end = parseTimeToSeconds(endStr.trim());

    if (start === null || end === null) return false;
    if (start >= end) return false;

    return true;
}

// Usage example with the input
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
// When the format dropdown is on Auto, the backend picks the real format from
// the video bitrate (AUTO_FORMAT_BY_BITRATE). The response of every settings
// calculation tells us which one it picked, so the speed slider can preview
// the values of THAT codec instead of assuming x264.
let lastAutoFormat = null;

// --- Processing speed control (quality/speed balance slider) -----------------
// The slider snaps to the real speed values the selected codec offers: the
// exact numbers the backend passes to ffmpeg (x264/x265 "-preset", VP9/aom
// "-cpu-used", SVT-AV1 "-preset", NVENC "-preset pN"). The leftmost position
// (-1) is Auto: the backend picks a speed from the target bitrate.
const speedSlider = document.getElementById('processingSpeed');
const speedRec = document.getElementById('speedRecomendation');

// Short explanation for each zone of the balance (shared by all codecs)
function speedZoneDesc(pct) {
    if (pct <= 8) return 'Prioriza la calidad al máximo; proceso muy lento';
    if (pct <= 25) return 'Muy buena calidad; proceso lento';
    if (pct <= 42) return 'Buena calidad manteniendo buena velocidad';
    if (pct <= 58) return 'Equilibrio recomendado entre calidad y velocidad';
    if (pct <= 75) return 'Proceso rápido; calidad ligeramente menor';
    if (pct <= 92) return 'Prioriza la velocidad; calidad menor';
    return 'La compresión más rápida; la calidad se reduce';
}

// Stop tables: each entry pairs the percentage sent to the backend with the
// exact value the backend will use at that percentage, so the label always
// shows the real number the codec will receive.
const SPEED_STOPS = {
    // libx264 / libx265: -preset veryslow..ultrafast — left = best quality
    // (slowest), right = fastest, same direction as every other codec
    x264: ['veryslow', 'slower', 'slow', 'medium', 'fast', 'faster', 'veryfast', 'superfast', 'ultrafast']
        .map((p, i) => ({ pct: Math.round(i * 100 / 8), label: p })),
    // libvpx-vp9: -cpu-used 0..5 (0 also switches -quality to "best")
    vp9: [0, 1, 2, 3, 4, 5].map(v => ({ pct: v * 20, label: `${v}` })),
    // libaom-av1: -cpu-used 0..8
    aom: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(v => ({ pct: Math.round(v * 100 / 8), label: `${v}` })),
    // libsvtav1: -preset 2..12; the backend bumps 0% to 9% because presets
    // 0-1 take absurd amounts of time, so the slowest usable preset is 3
    svt: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((v, i) => ({ pct: i === 0 ? 0 : 10 + i * 10, label: `${v}` })),
    // hevc_nvenc / av1_nvenc: -preset p1..p7
    nvenc: [1, 2, 3, 4, 5, 6, 7].map(p => ({ pct: Math.round((p - 1) * 100 / 6), label: `p${p}` })),
    // av1_qsv: -preset veryslow..veryfast (7 steps, x264-style names)
    qsv: ['veryslow', 'slower', 'slow', 'medium', 'fast', 'faster', 'veryfast']
        .map((p, i) => ({ pct: Math.round(i * 100 / 6), label: p })),
    // av1_amf: -quality quality|balanced|speed (3 levels)
    amf: ['quality', 'balanced', 'speed'].map((p, i) => ({ pct: i * 50, label: p })),
};

// Which stop table applies to the selected format. null = the format has no
// speed parameter at all (fixed GPU pipeline), so the slider cannot affect it.
function speedStopsForFormat(format) {
    switch (format) {
        case 'mp4':
        case 'mp4Hevc':
            return SPEED_STOPS.x264;
        case 'webm':
            return SPEED_STOPS.vp9;
        case 'webmAv1':
        case 'av1':
            return SPEED_STOPS.aom;
        case 'webmSVT-Av1':
            return SPEED_STOPS.svt;
        case 'mp4HevcNVIDIA':
            return SPEED_STOPS.nvenc;
        case 'webmAv1NVIDIA':
            return SPEED_STOPS.nvenc;
        case 'webmAv1Intel':
            return SPEED_STOPS.qsv;
        case 'webmAv1AMD':
            return SPEED_STOPS.amf;
        default:
            // No format chosen yet (the backend picks one automatically):
            // preview with the x264/x265 table, the most common case.
            return SPEED_STOPS.x264;
    }
}

function nearestStop(stops, pct) {
    let best = stops[0];
    for (const s of stops) {
        if (Math.abs(s.pct - pct) < Math.abs(best.pct - pct)) best = s;
    }
    return best;
}

function currentSpeedStops() {
    // Explicit format first; otherwise the format the backend picked on the
    // last calculation while the dropdown is on Auto (before any calculation
    // there is nothing to go on: x264 is the most common case).
    return speedStopsForFormat(getSelectedFormatValue() || lastAutoFormat);
}

// Fill + dot color: SOLID color (no gradient painted), but CHOSEN by
// continuous interpolation between the reference colors below according to
// the exact position on the track. The stops mirror the tiers of the balance
// description (cool blues = quality side, violet = balance, warm oranges/reds
// = speed side); every position gets its own interpolated color, so no two
// positions share the same color. The dot uses the same sampled color, so it
// always matches the fill it sits on.
const SPEED_GRADIENT = [
    { at: 0,   color: [0x3d, 0x6b, 0xff] }, // azul intenso — calidad máxima
    { at: 16,  color: [0x4d, 0xa3, 0xff] }, // azul — muy buena calidad
    { at: 33,  color: [0x55, 0xe0, 0xff] }, // cian — buena calidad
    { at: 50,  color: [0xa8, 0x6b, 0xff] }, // violeta — equilibrio
    { at: 66,  color: [0xff, 0xb1, 0x4d] }, // ámbar — proceso rápido
    { at: 83,  color: [0xff, 0x7a, 0x4d] }, // naranja — prioriza velocidad
    { at: 100, color: [0xff, 0x4d, 0x4d] }, // rojo — máxima velocidad
];

// Interpolated solid color at track percentage `pct` (0..100): linear blend
// of the two reference colors around it.
function speedColorAt(pct) {
    const stops = SPEED_GRADIENT;
    if (pct <= stops[0].at) return stops[0].color;
    for (let i = 1; i < stops.length; i++) {
        if (pct <= stops[i].at) {
            const a = stops[i - 1];
            const b = stops[i];
            const t = (pct - a.at) / (b.at - a.at);
            return a.color.map((v, j) => Math.round(v + (b.color[j] - v) * t));
        }
    }
    return stops[stops.length - 1].color;
}

function showSpeedStop(stop) {
    const desc = speedZoneDesc(stop.pct);
    speedRec.innerHTML = `<b>${stop.label}</b> — ${desc}`;
    speedSlider.title = `${stop.label} — ${desc}`;
}

// Visible thumb + fill: the native input thumb is invisible (styles.css) and
// only acts as the drag/keyboard hit area; the dot and the colored fill are
// separate absolutely-positioned elements drawn over the track. They are
// POSITIONED from JS but ANIMATED by CSS transitions: every new left/width
// simply retargets the running transition, so the movement stays smooth no
// matter how fast the events arrive — no rAF loop, no lag, no fight with the
// native drag.
const speedDot = document.getElementById('speedThumb');
const speedFill = document.getElementById('speedFill');
const speedControl = speedSlider.parentElement;
const SPEED_THUMB_W = 22;

// Position dot + fill for slider value `raw` (-1 = Auto: no dot, empty
// track). The slider runs -1..100, so the travel fraction of a value is
// (raw + 1) / 101. Both take the SOLID interpolated color at this exact
// position; the CSS transitions animate width and color between stops.
function placeSpeedDot(raw) {
    const rect = speedSlider.getBoundingClientRect();
    const ctrl = speedControl.getBoundingClientRect();
    const base = rect.left - ctrl.left;
    const travel = rect.width - SPEED_THUMB_W;
    const frac = (raw + 1) / 101;

    if (raw < 0) {
        speedDot.style.display = 'none';
        speedFill.style.width = '0px';
        return;
    }

    speedDot.style.display = 'block';
    const c = speedColorAt(frac * 100);
    const rgb = `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
    // Center of the thumb for this value; the fill stops at that center.
    const center = base + SPEED_THUMB_W / 2 + frac * travel;

    speedDot.style.left = `${center - SPEED_THUMB_W / 2}px`;
    speedDot.style.background = rgb;

    speedFill.style.left = `${base}px`;
    speedFill.style.top = `${rect.top - ctrl.top}px`;
    speedFill.style.height = `${rect.height}px`;
    speedFill.style.width = `${center - base}px`;
    speedFill.style.background = rgb;
}

function refreshSpeedLabel() {
    const raw = Number(speedSlider.value);

    // Auto: empty track, no dot
    if (raw < 0) {
        speedSlider.disabled = false;
        placeSpeedDot(raw);
        const desc = 'El backend elige la velocidad según el bitrate objetivo';
        speedRec.innerHTML = `<b>Auto</b> — ${desc}`;
        speedSlider.title = `Auto — ${desc}`;
        return;
    }

    const stops = currentSpeedStops();

    // Formats without a speed parameter (kept as a safety fallback)
    if (!stops) {
        speedSlider.disabled = true;
        placeSpeedDot(-1);
        const note = 'Este formato no tiene ajuste de velocidad';
        speedRec.innerHTML = `<b>GPU</b> — ${note}`;
        speedSlider.title = note;
        return;
    }

    speedSlider.disabled = false;

    // Snap: the value only ever rests on real codec values
    const stop = nearestStop(stops, raw);
    if (stop.pct !== raw) speedSlider.value = stop.pct;
    placeSpeedDot(stop.pct);
    showSpeedStop(stop);
}

// Live behavior of the slider:
// - Snapping is ALWAYS on, INCLUDING while holding: on every pointer update
//   ('input') the value is forced SYNCHRONOUSLY to the nearest codec stop.
//   Event handlers run before the browser paints, so the underlying value is
//   only ever a real codec value.
// - The VISIBLE dot + fill then glide to that stop via CSS transitions
//   (placeSpeedDot only writes the target; the transition does the rest and
//   retargets mid-flight if the value changes again).
// - The caption text updates in the same handler, so it always shows the
//   value being dragged through.
// - Release ('change') re-asserts the exact stop; the generic
//   '.settings-input' change listener attached later reads this value and
//   sends it to the backend.
speedSlider.addEventListener('input', () => {
    const raw = Number(speedSlider.value);
    const stops = currentSpeedStops();
    if (raw < 0 || !stops) {
        refreshSpeedLabel();
        return;
    }
    const stop = nearestStop(stops, raw);
    if (stop.pct !== raw) speedSlider.value = stop.pct;
    showSpeedStop(stop);
    placeSpeedDot(stop.pct);
});
speedSlider.addEventListener('change', refreshSpeedLabel);
// Keep the dot aligned when the layout changes under us
window.addEventListener('resize', refreshSpeedLabel);
refreshSpeedLabel();
refreshAudioOriginalOption();

// Returns null at the Auto position (the backend picks a speed from the bitrate)
function getProcessingSpeedSetting() {
    const value = Number(speedSlider.value);
    return value < 0 ? null : value;
}

// Get the selected value
function getSelectedFormatValue() {
    return document.getElementById('formatValue').getAttribute('value') || null;
}

// Get the selected audio quality ('auto' | 'normal' | 'medium' | 'high' |
// 'original') from the custom dropdown button.
function getSelectedAudioQuality() {
    return document.getElementById('audioQualityValue').getAttribute('value') || 'auto';
}

// Which source audio codecs each container accepts when keeping the original
// audio track untouched (-c:a copy). null = any codec. Keep in sync with
// AUDIO_COPY_CONTAINER in backend/modules/compressor/compressor.js.
const AUDIO_COPY_CONTAINER = {
    mp4: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac'],
    webm: ['opus', 'vorbis'],
    mkv: null,
};

const CONTAINER_NAMES = { mp4: 'MP4', webm: 'WebM', mkv: 'MKV' };

function containerForFormat(fmt) {
    if (!fmt) return null;
    if (fmt.startsWith('mp4')) return 'mp4';
    if (fmt.startsWith('webm')) return 'webm';
    if (fmt === 'av1') return 'mkv';
    return null;
}

// Update the "Original" audio option: it becomes disabled (with the reason
// shown next to it) when the target container cannot hold the source audio
// codec — e.g. MP4 with an Opus source — and falls back to Auto if it was
// selected when that happened.
function refreshAudioOriginalOption() {
    const opt = document.getElementById('audioOriginalOption');
    const warn = document.getElementById('audioOriginalWarn');
    if (!opt || !warn) return;

    const container = containerForFormat(getSelectedFormatValue() || lastAutoFormat);
    const allowed = container ? AUDIO_COPY_CONTAINER[container] : null;
    const src = ((videoInfo && videoInfo.audioCodec) || '').toLowerCase();

    let ok = true;
    let reason = '';
    if (container && allowed !== null && videoInfo) {
        if (!videoInfo.hasAudio || !src) {
            ok = false;
            reason = `${CONTAINER_NAMES[container]}: el video no tiene pista de audio`;
        } else if (!allowed.includes(src)) {
            ok = false;
            reason = `${CONTAINER_NAMES[container]} no admite audio ${src.toUpperCase()} original`;
        }
    }

    opt.classList.toggle('disabled', !ok);
    warn.style.display = ok ? 'none' : 'inline';
    warn.textContent = ok ? '' : `⚠ ${reason}`;

    if (!ok && getSelectedAudioQuality() === 'original') {
        setAudioQuality('auto');
    }
}

// Select an audio quality programmatically: sets the button's value and label
// from the matching dropdown option.
function setAudioQuality(value) {
    const button = document.getElementById('audioQualityValue');
    const opt = document.querySelector(`#audioQualityContent .option[value="${value}"]`);
    if (!button || !opt) return;
    button.setAttribute('value', value);
    button.innerHTML = opt.innerHTML;
}

async function updateSettings() {
    if (videoInfo !== null) {
        // Get the current values
        const objectiveMB = parseInt(document.getElementById('objectiveMB').value);
        const cutRange = document.getElementById('cutRange').value;
        const processingSpeed = getProcessingSpeedSetting();
        const resolution = document.getElementById('resolution').value;
        const audioQuality = getSelectedAudioQuality();
        let audioPriority, audioStereo;

        if (audioQuality === 'auto') {
            const sourceAudioBitrate = (videoInfo.audioBitrate || 0) / 1000;
            audioStereo = sourceAudioBitrate >= 64;
            audioPriority = false;
        } else if (audioQuality === 'original') {
            // Values irrelevant when the track is copied untouched, but the
            // backend contract expects them
            audioPriority = false;
            audioStereo = true;
        } else {
            audioPriority = audioQuality === 'high';
            audioStereo = audioQuality === 'medium' || audioQuality === 'high';
        }
        const format = getSelectedFormatValue();
        const doublePass = document.getElementById('doublePass').value;

        // Compute dynamic values (simulated)

        const userSettings = {
            objectiveMB: objectiveMB,
            cutRange: cutRange,
            processingSpeed: processingSpeed,
            resolution: resolution === "auto" ? null : resolution,
            audioIsPriority: audioPriority,
            audioIsStereo: audioStereo,
            audioIsOriginal: audioQuality === 'original',
            // Explicit "Sin audio" dropdown option: the backend drops the
            // audio track and the video keeps the whole bitrate budget.
            audioNone: audioQuality === 'none',
            outputFormat: format, // 'webm' | 'mp4' | 'hevc' | 'av1'
            doublePass: doublePass // 'disabled' | 'si' ('auto' is still accepted by the backend)
        };

        publicUserSettings = userSettings;

        const result = await window.backendBridge.generateCompressionFFmpegCommands(videoInfo, userSettings);
        currentResult = result;
        console.log(result);
        const resultSettings = result.settings

        // Remember the backend's auto format choice so the speed slider can
        // preview the real codec's values (only while no format is picked)
        if (!getSelectedFormatValue()) lastAutoFormat = resultSettings.outputFormat;
        // Re-snap the slider to the values of the (possibly new) codec
        refreshSpeedLabel();
        // Re-check whether this container accepts the original audio
        refreshAudioOriginalOption();


        // Update the UI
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
        // Exact bps figure: show kbps with decimals when the value is not
        // a whole kbps (tiny targets), instead of silently rounding.
        const videoKbps = resultSettings.videoBitrateBps != null
            ? resultSettings.videoBitrateBps / 1000
            : resultSettings.videoBitrate;
        document.getElementById('calcVideoBitrate').textContent =
            Number.isInteger(videoKbps) ? videoKbps : videoKbps.toFixed(2);
        // When the audio track had to be dropped (tiny budget), say so
        // instead of showing a fake 0 kbps. When it is copied untouched,
        // show the source's real bitrate (the copy keeps it and the video
        // budget subtracts it). If the probe could not read it, show a dash
        // instead of the backend's 128 kbps fallback, which would be a
        // made-up number here.
        if (resultSettings.audioDropped) {
            document.getElementById('calcAudioBitrate').textContent = '-';
            document.getElementById('calcAudioChannels').textContent = 'No audio';
        } else if (resultSettings.audioOriginal) {
            const sourceKbps = Math.round((videoInfo.audioBitrate || 0) / 1000);
            document.getElementById('calcAudioBitrate').textContent = sourceKbps > 0 ? sourceKbps : '-';
            document.getElementById('calcAudioChannels').textContent = 'Original';
        } else {
            const audioKbps = resultSettings.audioBitrateBps != null
                ? resultSettings.audioBitrateBps / 1000
                : resultSettings.audioBitrate;
            document.getElementById('calcAudioBitrate').textContent =
                Number.isInteger(audioKbps) ? audioKbps : audioKbps.toFixed(2);
            document.getElementById('calcAudioChannels').textContent = audioStereo ? 'Stereo' : 'Mono';
        }
        document.getElementById('calcResolution').textContent = resultSettings.resolution;
        document.getElementById('calcSegments').textContent = resultSettings.numSegments;
        const calcSpeedEl = document.getElementById('calcProcessingSpeed');
        if (getProcessingSpeedSetting() === null) {
            // Auto speed: show the REAL value the chosen codec will use
            // (e.g. "Auto · 3" for SVT-AV1 preset 3), not the internal %.
            const stops = speedStopsForFormat(resultSettings.outputFormat);
            const stop = stops ? nearestStop(stops, resultSettings.processingSpeed) : null;
            calcSpeedEl.textContent = stop ? `Auto · ${stop.label}` : `Auto · ${resultSettings.processingSpeed}%`;
        } else {
            // Show the real value the codec will use (e.g. "slow", "p4")
            const stops = speedStopsForFormat(resultSettings.outputFormat);
            const stop = stops ? nearestStop(stops, resultSettings.processingSpeed) : null;
            calcSpeedEl.textContent = stop ? stop.label : `${resultSettings.processingSpeed}%`;
        }

        // Display double pass
        const calcDoublePassEl = document.getElementById('calcDoublePass');
        const doublePassEl = document.getElementById('doublePass');
        const calculatedDoublePass = resultSettings.doublePass;
        if (doublePassEl.value === 'si') {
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



// Get the language with a fallback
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
        // Check the video is valid using ffprobe (local and very fast)
        const info = await window.backendBridge.getVideoInfo(file);
        const isValid = info && info.duration > 0 && info.size > 0;

        if (!isValid) throw new Error("Invalid video file");

        const videoFile = await window.backendBridge.localPathToUrl(file);

        // Valid video: add it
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

        // 1. Create a separate listener function
        function handleFFmpegProgress(data) {
            if (data.folderID === ID && finished === false) {
                console.log('[FFmpeg progress]', data);
                const TotalSeconds = 10; // make sure it is converted to a number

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

                    // UI, progress bar, etc. can be updated here
                    loadingWidget.updatePart(previewPart, percent, getTranslatedMessage("speed") + data.info.speed + " / " + formattedPercent + "%");
                }
            }
        }


        // 2. Attach the listener BEFORE the await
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
            alert(getTranslatedMessage('ffmpegError') + (err && err.message ? '\n' + err.message : ''));
            finished = true;
            unlisten();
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

        // 1. Create a separate listener function
        function handleFFmpegProgress(data) {
            if (data.folderID === ID && finished === false) {
                console.log('[FFmpeg progress]', data);

                if (data.info.progress === 'end') {
                    finished = true;
                    unlisten();

                    document.getElementById('output-container').style.display = 'block';
                    document.getElementById('output-container').innerHTML = "";
                    loadingContainer.innerHTML = "";

                    tryAddVideoWithRetries(LocalCurrentResult.settings.finalOutput, 1);
                    return;
                }

                const TotalSeconds = 10; // make sure it is converted to a number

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

                    // UI, progress bar, etc. can be updated here
                    loadingWidget.updatePart(previewPart, percent, getTranslatedMessage("speed") + data.info.speed + " / " + formattedPercent + "%");
                }
            }
        }


        // 2. Attach the listener BEFORE the await
        const unlisten = window.backendReceiver.onFFmpegProgress(ID, handleFFmpegProgress);
        try {
            // 3. Ejecutar FFmpeg
            console.log("q0")

            await window.backendBridge.addJob(LocalCurrentResult);
            console.log("q1")
        } catch (err) {
            console.error('FFmpeg failed:', err);
            alert(getTranslatedMessage('ffmpegError') + (err && err.message ? '\n' + err.message : ''));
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
    // Create a div for the file and its content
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
                // Determine the div content based on the file type
                if (mimeType.startsWith('video/')) {
                    // If it is a video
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
        // If it is audio
        videoDiv.innerHTML = `
            ${downloadButtons}
            <audio id="outputAudio" controls src="./${videoURL}"></audio>
            <div id="infoDivOutput">
                <p id="sizeOutput"></p>
                <p id="durationOutput"></p>
            </div>
        `;
    } else if (mimeType.startsWith('image/')) {
        // If it is an image
        videoDiv.innerHTML = `
            ${downloadButtons}
            <img id="outputImage" src="./${videoURL}" alt="${fileName}" style="max-width: 100%; height: auto;">
            <div id="infoDivOutput">
                <p id="sizeOutput"></p>
            </div>
        `;
    } else {
        // If it is an unknown type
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

    // Append the div to the output container
    document.getElementById('output-container').appendChild(videoDiv);

    // Update the video element and the download button
    const outputVideo = videoDiv.querySelector('#outputVideo');
    outputVideo.style.display = 'block';
    const outputVideoClient = new VideoStreamClient(outputVideo);
    outputVideoClient.loadVideo(originalPath); //await

    // Update the output container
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

    // Create all bars up front
    const partIds = formats.map(f => loadingWidget.addPart(`Formato: ${f.name}`, 0));

    let startPreviewTime = null;
    let firstVideoAdded = false;

    const outputContainer = document.getElementById('output-container');
    outputContainer.innerHTML = ""; // Clear before adding new videos

    await updateSettings();

    const currentSettings = publicUserSettings;

    const lastPercents = new Array(formats.length).fill(0);
    for (let i = 0; i < formats.length; i++) {
        console.log(`▶ Testing format: ${formats[i].name}`);

        let userSettings = currentSettings || {};
        console.log(userSettings)

        userSettings.PreviewStartTime = startPreviewTime || null;
        userSettings.outputFormat = formats[i].id; // Set the current format
        console.log(userSettings)

        const formatStartTime = performance.now(); // <-- Format start time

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
                console.log('[FFmpeg progress]', data);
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

            // Add the video using the retrying helper
            const added = await tryAddVideoWithRetries(result.previewCommand.outputFile, 1, formats[i].name, separator);

            if (added && !firstVideoAdded) {
                firstVideoAdded = true;
            }

            // Calcular tiempo transcurrido
            const formatEndTime = performance.now();
            const elapsedSeconds = ((formatEndTime - formatStartTime) / 1000).toFixed(1);

            // Mark the bar complete on finish, with time
            loadingWidget.updatePart(partIds[i], 100, `✅ Listo en ${elapsedSeconds}s: ${formats[i].name}`);

        } catch (err) {
            console.warn(`⚠ Error with format ${formats[i].name}:`, err);
            loadingWidget.updatePart(partIds[i], 100, "❌ Error / No compatible");
            if (unlistenFn) { unlistenFn(); unlistenFn = null; }
            continue;
        }
    }
}


// Event for the "PREVIEW ALL FORMATS" button
// PREVIEW ALL FORMATS row. This is a .option inside the formats dropdown but
// it must NOT go through the generic option handler: both listeners used to
// fire on the same click — one starting the previews and the other overwriting
// the UI with a normal calculation — so it "worked sometimes". Attached to the
// whole row so clicking anywhere in it works, and it closes the dropdown.
const previewAllOption = document.getElementById('previewAll').closest('.option');
previewAllOption.addEventListener('click', async () => {
    if (!videoInfo) {
        alert(getTranslatedMessage("videoInputMissing"));
        return;
    }
    document.querySelector('.settings-dropdown-content:not(#audioQualityContent)').style.display = 'none';
    await previewAllFormats(videoInfo);
});


















document.addEventListener('DOMContentLoaded', () => {
    // Formats dropdown
    const dropdownButton = document.getElementById('formatValue');
    const dropdownContent = document.querySelector('.settings-dropdown-content:not(#audioQualityContent)');

    dropdownButton.addEventListener('click', () => {
        dropdownContent.style.display = dropdownContent.style.display === 'block' ? 'none' : 'block';
    });

    // Audio quality dropdown (custom, like the formats one: it needs a
    // disable-with-warning state that a native <select> cannot show)
    const audioButton = document.getElementById('audioQualityValue');
    const audioContent = document.getElementById('audioQualityContent');
    audioButton.addEventListener('click', () => {
        audioContent.style.display = audioContent.style.display === 'block' ? 'none' : 'block';
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.settings-dropdown')) {
            dropdownContent.style.display = 'none';
            audioContent.style.display = 'none';
        }
    });

    document.querySelectorAll('.settings-dropdown-content .option').forEach(opt => {
        if (opt.closest('#audioQualityContent')) return; // has its own handler below
        if (opt.querySelector('#previewAll')) return;    // has its own handler below
        opt.addEventListener('click', () => {
            dropdownButton.innerHTML = opt.innerHTML;
            dropdownContent.style.display = 'none';
            document.getElementById('formatValue').setAttribute('value', opt.getAttribute("value"));
            updateSettings();
            // Re-snap the speed slider to the values the new codec offers,
            // and re-check whether the container accepts the original audio
            refreshSpeedLabel();
            refreshAudioOriginalOption();
        });
    });

    audioContent.querySelectorAll('.option').forEach(opt => {
        opt.addEventListener('click', () => {
            if (opt.classList.contains('disabled')) return;
            audioButton.setAttribute('value', opt.getAttribute('value'));
            audioButton.innerHTML = opt.innerHTML;
            audioContent.style.display = 'none';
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

    // Select all inputs with the 'settings-input' class
    const inputs = document.querySelectorAll('.settings-input');

    // Attach a change listener to each one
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
