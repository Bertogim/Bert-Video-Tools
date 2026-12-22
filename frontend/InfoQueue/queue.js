async function fetchJobs() {
    // 🔌 aquí iría tu llamada real al backend
    // const res = await fetch('/api/getJobs');
    // return await res.json();

    return await window.backendBridge.getJobs();
    /*
                // fake data para test
                return [
                    {
                        id: "job-123",
                        status: "pending",
                        createdAt: "2025-08-26T22:41:24.143Z",
                        updatedAt: "2025-08-26T22:41:24.144Z",
                        currentCommandIndex: 0,
                        table: {
                            id: 1499,
                            commands: [{ command: "ffmpeg -i input.mp4 -c:v libsvtav1 out.webm" }]
                        }
                    },
                    {
                        id: "job-124",
                        status: "processing",
                        createdAt: "2025-08-26T22:41:24.143Z",
                        updatedAt: "2025-08-26T22:41:24.144Z",
                        currentCommandIndex: 1,
                        table: {
                            id: 1500,
                            commands: [{ command: "ffmpeg -i input2.mp4 -c:v libsvtav1 out2.webm" }]
                        }
                    }
                ];
                */
}

async function renderJobs() {
    const jobs = await fetchJobs();
    const tbody = document.querySelector("#jobsTable tbody");
    tbody.innerHTML = "";

    Object.values(jobs).forEach(group => {
        group.forEach(job => {
            const tr = document.createElement("tr");

            const tdId = document.createElement("td");
            tdId.textContent = job.id;

            const tdStatus = document.createElement("td");
            tdStatus.className = "status " + job.status;
            tdStatus.textContent = job.status;

            const tdCommands = document.createElement("td");
            tdCommands.textContent = job.table.commands.length + " cmds";

            const tdCreated = document.createElement("td");
            tdCreated.textContent = new Date(job.createdAt).toLocaleString();

            const tdUpdated = document.createElement("td");
            tdUpdated.textContent = new Date(job.updatedAt).toLocaleString();

            const tdActions = document.createElement("td");
            if (job.status === "processing") {
                //tdActions.innerHTML = `<button class="pause" onclick="pauseJob('${job.id}')">Pause</button>`;
            }
            if (job.status === "paused" || job.status === "pending") {
                tdActions.innerHTML += `<button class="resume" onclick="resumeJob('${job.id}')">Resume</button>`;
            }
            if (job.status !== "completed" && job.status !== "canceled" && job.status !== "failed") {
                tdActions.innerHTML += `<button class="cancel" onclick="cancelJob('${job.id}')">Cancel</button>`;
            }

            tr.appendChild(tdId);
            tr.appendChild(tdStatus);
            tr.appendChild(tdCommands);
            tr.appendChild(tdCreated);
            tr.appendChild(tdUpdated);
            tr.appendChild(tdActions);

            tbody.appendChild(tr);

        });
    });
}

function pauseJob(id) {
    console.log("Pause", id);
    // await fetch(`/api/pauseJob?id=${id}`, { method: 'POST' })
    return window.backendBridge.pauseJob(id);
}
function resumeJob(id) {
    console.log("Resume", id);
    // await fetch(`/api/resumeJob?id=${id}`, { method: 'POST' })
    return window.backendBridge.resumeJob(id);
}
function cancelJob(id) {
    console.log("Cancel", id);
    // await fetch(`/api/cancelJob?id=${id}`, { method: 'POST' })
    return window.backendBridge.cancelJob(id);
}

// refrescar cada 2 segundos
setInterval(renderJobs, 1000);
renderJobs();