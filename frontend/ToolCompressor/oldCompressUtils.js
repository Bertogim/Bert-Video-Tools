
function updateProgress() {
    document.getElementById('estimatedTime').style.display = 'block';
    document.getElementById('speed').style.display = 'block';

    const data = getRunData();

    const MidWaitTimeBetweenParts = 8

    //worker.setLogger(({ type, message }) => {
    //    if (type == 'fferr') {
    //        const regex = /frame=\s*(\d+)/;
    //        const match = message.match(regex);
    //        processedFrames = Number(match[1]); // The captured frame number
    //    }
    //});

    processedFrames = data.frame

    let localProcessedFrames = processedFrames
    if (videoParts !== 1) {
        localProcessedFrames = processedFrames + (totalFrames / videoParts) * (currentPart - 1)
    }


    const percent = (localProcessedFrames / totalFrames) * 100;
    document.getElementById('progress').textContent = `Progress: ${percent.toFixed(2)}%`;
    document.getElementById('progress').setAttribute("es-translation", `Progreso: ${percent.toFixed(2)}%`);

    document.getElementById('speed').textContent = `Speed: x${data.speed}`;
    document.getElementById('speed').setAttribute("es-translation", `Velocidad: x${data.speed}`);

    if (percent <= 5) {
        document.getElementById('estimatedTime').textContent = `Estimated time remaining: Calculating...`;
        document.getElementById('estimatedTime').setAttribute("es-translation", `Tiempo estimado restante: Calculando...`);
    } else {
        if (localProcessedFrames > 0 && startTime) {
            const elapsedTime = (Date.now() - startTime) / 1000;
            const estimatedTotalTime = (elapsedTime / localProcessedFrames) * totalFrames;
            let remainingTime = 0
            if (videoParts !== 1) {
                remainingTime = estimatedTotalTime - elapsedTime + (MidWaitTimeBetweenParts * (videoParts - currentPart));
            } else {
                remainingTime = estimatedTotalTime - elapsedTime;
            }
            const remainingMinutes = Math.floor(remainingTime / 60);
            const remainingSeconds = Math.floor(remainingTime % 60);
            document.getElementById('estimatedTime').textContent = `Estimated time remaining: ${remainingMinutes}m ${remainingSeconds}s`;
            document.getElementById('estimatedTime').setAttribute("es-translation", `Tiempo estimado restante: ${remainingMinutes}m ${remainingSeconds}s`);
        }
    }
    console.log(localProcessedFrames + ' / ' + totalFrames + ' | ' + percent.toFixed(3) + '%')
}

async function compressPressed(Preview) {
    const PreviewTime = 10
    const videoInput = document.getElementById('videoInput').file[0];
    const targetSizeMB = parseFloat(document.getElementById('sizeInput').value);
    const loader = document.getElementById('loader');
    const manualDurationStr = document.getElementById('manualDuration').value;
    videoParts = Number(document.getElementById('videoParts').value);
    if (videoParts == "") { videoParts = 1 }

    // Alert messages in both languages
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
        }
    };

    // Get the current language
    function getCurrentLanguage() {
        // When the language is not in localStorage, default to English
        return localStorage.getItem('selectedLanguage');
    }

    // Get the translated message
    function getTranslatedMessage(key) {
        const language = getCurrentLanguage(); // Get the current language
        return messages[key][language];        // Return the translated message
    }

    // Validations with messages in the selected language
    if (!videoInput) {
        alert(getTranslatedMessage('videoInputMissing')); // Show the translated message
        return;
    }

    if (!durationObtained && !manualDurationStr) {
        alert(getTranslatedMessage('durationMissing')); // Show the translated message
        return;
    }

    if (isNaN(targetSizeMB) || targetSizeMB <= 0) {
        alert(getTranslatedMessage('invalidTargetSize')); // Show the translated message
        return;
    }



    // When the duration was not detected automatically, take it from the manual field
    if (!durationObtained) {
        videoDuration = parseManualDuration(manualDurationStr) - 1;
    }

    const targetSizeBits = targetSizeMB * 8 * 1024 * 1024;
    const bitrate = (targetSizeBits / videoDuration) * 0.825; //We multiply 0.8 in case the output is a bit bigger
    const bitrateKbps = Math.floor((bitrate / 1000)) * videoParts;

    let preset = document.getElementById('speedSelect').value;
    const fps = document.getElementById('qualitySelect').value.toString();

    if (fps <= 10) {
        preset = "medium"
    }
    if (fps <= 5) {
        preset = "slow"
    }

    if (Preview == false) {
        totalFrames = Math.floor(videoDuration * fps);
    } else {
        totalFrames = Math.floor(PreviewTime * fps);
    }
    console.log(`Bitrate: ${bitrateKbps} kbps`);
    console.log(`FPS: ` + fps)
    console.log(`Threads: ` + navigator.hardwareConcurrency.toString())

    loader.style.display = 'block';

    let MultiThread = true;
    if (document.getElementById('multiThreadSelect').value == "false") {
        MultiThread = false;
    };


    await initializeFFmpeg(MultiThread);
    document.getElementById('multiThreadSelect').classList.add("disabled");
    document.getElementById('multiThreadSelect').disabled = true;

    if (fileMounted) {
        unmountPaths(["/input", "/output"])
    }

    createDirs(["/input", "/output"])

    const inputPath = await mountFile(videoInput, "/input");
    fileMounted = true;

    const fileNameWithoutExt = videoInput.name.split('.').slice(0, -1).join('.').replace(/ /g, '_');
    outputFileName = `${fileNameWithoutExt}-compressed.mp4`;
    console.log(videoInput.name)


    startTime = Date.now();

    const intervalId = setInterval(updateProgress, 500);

    document.getElementById('output-container').style.display = 'none';
    const outputContainer = document.getElementById("output-container")
    outputContainer.innerHTML = ''

    async function addVideo(data, videoPart) {
        // Read the compressed video
        const videoBlob = data//new Blob([data.buffer], { type: 'video/mp4' });
        const videoURL = URL.createObjectURL(videoBlob);

        // Create a div for the video and its content
        const videoDiv = document.createElement('div');
        videoDiv.id = 'output-video';
        videoDiv.innerHTML = `
            <a id="downloadButton" download="output_video.mp4" es-translation="Descargar Video Comprimido">Download Compressed Video</a>
            <video id="outputVideo" controls></video>
            <div id="infoDivOutput">
                <p id="sizeOutput"></p>
                <p id="durationOutput"></p>
            </div>
        `;
        const localCurrentPart = videoPart + 1

        if (videoParts !== 1) {
            if (previewing == false) {
                if (videoParts !== (localCurrentPart)) {
                    videoDiv.insertAdjacentHTML("beforeend", '<hr class="videoSeparator">');
                }
                videoDiv.insertAdjacentHTML("afterbegin", `<h2>Parte ${(localCurrentPart).toString()}</h2>`);
            }
        }


        // Append the div to the output container
        document.getElementById('output-container').appendChild(videoDiv);

        // Update the video element and the download button
        const outputVideo = videoDiv.querySelector('#outputVideo');
        outputVideo.src = videoURL;
        outputVideo.style.display = 'block';

        const downloadButton = videoDiv.querySelector('#downloadButton');
        downloadButton.href = videoURL;
        if (videoParts !== 1) {
            downloadButton.download = outputFileName.split('.').slice(0, -1).join('.') + "-" + (videoPart + 1).toString() + ".mp4"
        } else {
            downloadButton.download = outputFileName;
        }
        downloadButton.style.display = 'block';

        // Update the output container
        const sizeOutput = Math.floor(videoBlob.size / 1000000 * 100) / 100; // Size in MB
        videoDiv.querySelector('#sizeOutput').textContent = 'Size: ' + sizeOutput + ' MB';
        videoDiv.querySelector('#sizeOutput').setAttribute("es-translation", 'Tamaño: ' + sizeOutput + ' MB');

        const durationOutput = await getVideoDuration(videoBlob); // Get duration
        videoDiv.querySelector('#durationOutput').textContent = 'Duration: ' + Math.floor(durationOutput) + ' s';
        videoDiv.querySelector('#durationOutput').setAttribute("es-translation", 'Duración: ' + Math.floor(durationOutput) + ' s');
    }


    async function runWorker(startTime, endTime) {
        // Convertir startTime y endTime de segundos a hh:mm:ss.ms
        const formatTime = (timeInSeconds) => {
            if (timeInSeconds === null || timeInSeconds === undefined) return null;
            const hours = Math.floor(timeInSeconds / 3600);
            const minutes = Math.floor((timeInSeconds % 3600) / 60);
            const seconds = (timeInSeconds % 60).toFixed(2); // 2 decimal places
            return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(5, '0')}`;
        };

        const startArg = startTime !== null ? ['-ss', formatTime(startTime)] : [];
        const endArg = endTime !== null ? ['-to', formatTime(endTime)] : [];

        const presetArg = preset !== "default" ? ['-preset', preset] : [];


        // Check the startArg and endArg values
        //console.log('Start Arg:', startArg);
        //console.log('End Arg:', endArg);

        const cpuThreads = Math.max(1, navigator.hardwareConcurrency || 1);
        const args = [
            //'-threads', cpuThreads.toString(),
            '-hwaccel', 'auto',
            '-i', inputPath,
            ...startArg, // Add the start argument if present
            ...endArg,   // Add the end argument if present
            '-r', fps,
            '-b:v', `${bitrateKbps}k`,
            ...presetArg,
            '/output/output.mp4'
        ].filter(Boolean); // Filter out falsy values to avoid empty arguments

        console.log('Started FFmpeg with args:', args); // Print the final arguments

        await runFFmpegCommand(args)
        // Read the output file
        const data = await readVirtualFile("output/output.mp4")
        return data;
    }




    console.log("Started processing")
    try {
        if (Preview == false) {
            if (videoParts == 1) {
                // Process a single video
                const data = await runWorker(null, null);
                addVideo(data);
            } else {
                // Process the video in parts
                const partDuration = videoDuration / videoParts; // Duration of each part
                const promises = [];

                for (let i = 0; i < videoParts; i++) {
                    const startTime = i * partDuration;
                    const endTime = (i + 1) * partDuration;

                    currentPart = i + 1

                    // Process each part sequentially
                    const data = await runWorker(startTime, endTime);
                    addVideo(data, i);
                    // Show the output container
                    document.getElementById('output-container').style.display = 'block';
                }

                // Wait for all parts to be processed
                await Promise.all(promises);
            }
        } else {
            // Process the preview
            const data = await runWorker(0, PreviewTime);
            addVideo(data);
        }

    } catch (error) {
        console.error("Error during video processing:", error);
    } finally {
        // Clear the interval once the work is done
        clearInterval(intervalId);
    }



    console.log("Finished")

    //await worker.remove(videoInput.name);
    //await worker.remove(outputFileName);
    loader.style.display = 'none';
    document.getElementById('estimatedTime').style.display = 'none';
    document.getElementById('speed').style.display = 'none';
    document.getElementById('progress').textContent = `Progress: 100.00%`;
    document.getElementById('progress').setAttribute("es-translation", `Progreso: 100.00%`);

    previewing = false

    // Show the output container
    document.getElementById('output-container').style.display = 'block';

}


document.getElementById('compressButton').addEventListener('click', async () => {
    compressPressed(false);
});
document.getElementById('previewButton').addEventListener('click', async () => {
    compressPressed(true);
    previewing = true
});

// Get the duration of the compressed video
async function getVideoDuration(videoBlob) {
    return new Promise((resolve) => {
        const videoElement = document.createElement('video');
        videoElement.src = URL.createObjectURL(videoBlob);

        videoElement.addEventListener('loadedmetadata', () => {
            resolve(videoElement.duration);
        });

        videoElement.load();
    });
}