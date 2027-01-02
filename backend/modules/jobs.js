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

import { runCommand, runCommandWithProgress, newFolderNum } from './runCommand.js';


import SimpleStorage from './storage.js';

const storage = new SimpleStorage('video-tools-jobs.json');

// Utility
function getCurrentDateISO() {
  return new Date().toISOString();
}

// At startup: a job left in 'processing' by a previous backend run can never
// finish (the process running its command is gone). Mark those as failed
// instead of resetting them to 'pending': re-running would silently re-encode
// every old video on every startup.
(function initJob() {
  const queue = storage.get('jobQueue') || [];
  let updated = false;
  for (const job of queue) {
    if (job.status === 'processing') {
      job.status = 'failed';
      job.updatedAt = getCurrentDateISO();
      updated = true;
    }
  }
  if (updated) storage.set('jobQueue', queue);
})();

function addJob(table) {
  const queue = storage.get('jobQueue') || [];
  const newJob = {
    id: `job-${Date.now()}`,
    table,
    status: 'pending', // pending, processing, paused, completed, failed, canceled
    createdAt: getCurrentDateISO(),
    updatedAt: getCurrentDateISO(),
    currentCommandIndex: 0,
  };
  queue.push(newJob);
  storage.set('jobQueue', queue);
  return newJob;
}

function updateJobStatus(jobId, status) {
  const queue = storage.get('jobQueue') || [];
  const job = queue.find(j => j.id === jobId);
  if (!job) return null;
  job.status = status;
  job.updatedAt = getCurrentDateISO();
  storage.set('jobQueue', queue);
  return job;
}

function pauseJob(jobId) {
  // When pausing, cancel current command execution
  cancelCurrentCommand(jobId);
  return updateJobStatus(jobId, 'paused');
}

function resumeJob(jobId) {
  return updateJobStatus(jobId, 'pending');
}

function cancelJob(jobId) {
  // Cancel current command and mark as canceled
  cancelCurrentCommand(jobId);
  return updateJobStatus(jobId, 'canceled');
}

function getJobs() {
  const queue = storage.get('jobQueue') || [];
  return queue.reduce((acc, job) => {
    if (!acc[job.status]) acc[job.status] = [];
    acc[job.status].push(job);
    return acc;
  }, {});
}

// Placeholder: cancel current running command for a job
function cancelCurrentCommand(jobId) {
  // Implementation depends on your process manager
  // e.g., if you spawn with child_process, keep refs to kill here
  console.log(`Canceling current command of job ${jobId}`);
}

// Queue loop: check pending jobs
setInterval(() => {
  const queue = storage.get('jobQueue') || [];
  let changed = false;

  for (const job of queue) {
    if (job.status !== 'pending') continue;
    // Only one command runs at a time per job, but jobs are parallel
    job.status = 'processing';
    job.updatedAt = getCurrentDateISO();
    changed = true;
    console.log(`Processing job ${job.id}, command #${job.currentCommandIndex}`);
    const command = job.table.commands[job.currentCommandIndex].command;
    runCommand(job.table.id, command)
      .then((result) => {
        // Close the job out: leaving it in 'processing' forever made the
        // queue grow without limit (and this file is rewritten whole on
        // every change).
        const failed = result && result.success === false;
        job.currentCommandIndex += 1;
        if (failed) {
          job.status = 'failed';
        } else if (job.currentCommandIndex >= job.table.commands.length) {
          job.status = 'completed';
        } else {
          job.status = 'pending'; // more commands left in this job
        }
        job.updatedAt = getCurrentDateISO();
        storage.set('jobQueue', queue);
      })
      .catch(() => {
        job.status = 'failed';
        job.updatedAt = getCurrentDateISO();
        storage.set('jobQueue', queue);
      });
  }

  // Only touch the disk when something actually changed. This loop runs every
  // second and set() rewrites the whole file synchronously (JSON.stringify +
  // writeFileSync), which Windows Defender then scans on every write.
  if (changed) storage.set('jobQueue', queue);
}, 1000);


export { addJob, getJobs, pauseJob, resumeJob, cancelJob };



/*
Example of table:
{
    "commands": [
        {
            "command": "ffmpeg -y -hwaccel auto -i \"F:\\WHERE THE ANIMALS CROSS - PROYECTOS.mp4\" -c:v libsvtav1 -b:v 720k -pass 1 -passlogfile \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\passlog\" -an -vf \"scale=-2:720\" -threads 16 -f webm NUL",
            "type": "first-pass"
        },
        {
            "command": "ffmpeg -hwaccel auto -ss 00:00:00 -t 600 -i \"F:\\WHERE THE ANIMALS CROSS - PROYECTOS.mp4\" -c:v libsvtav1 -b:v 720k -vf \"scale=-2:720\" -threads 16 -preset 7 -c:a libopus -b:a 128k -ac 1 -compression_level 4 -y \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_part1.webm\"",
            "duration": 600,
            "segment": 1,
            "startTime": 0,
            "type": "second-pass"
        },
        {
            "command": "ffmpeg -hwaccel auto -ss 00:10:00 -t 337.28 -i \"F:\\WHERE THE ANIMALS CROSS - PROYECTOS.mp4\" -c:v libsvtav1 -b:v 720k -vf \"scale=-2:720\" -threads 16 -preset 7 -c:a libopus -b:a 128k -ac 1 -compression_level 4 -y \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_part2.webm\"",
            "duration": 337.28,
            "segment": 2,
            "startTime": 600,
            "type": "second-pass"
        },
        {
            "command": "mkvmerge -o \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_FINAL.webm\" \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_part1.webm\" + \"C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_part2.webm\"",
            "type": "merge"
        }
    ],
    "id": 1412,
    "settings": {
        "audioBitrate": 128,
        "finalOutput": "C:\\Users\\PC GAMING\\AppData\\Roaming\\bertogim-video-tools\\Output\\1412\\WHERE THE ANIMALS CROSS - PROYECTOS_compressed_FINAL.webm",
        "numSegments": 2,
        "outputFormat": "webmSVT-Av1",
        "processingSpeed": 4,
        "resolution": "1280x720",
        "segmentDuration": 600,
        "startPreviewTime": 440.4911340799874,
        "targetSizeMB": 99,
        "totalDuration": 937.28,
        "videoBitrate": 720
    },
    "videoInfo": {
        "audioChannels": 2,
        "audioCodec": "aac",
        "audioSampleRate": "48000",
        "bitrate": 15425246,
        "codec": "hevc",
        "duration": 937.28,
        "filename": "WHERE THE ANIMALS CROSS - PROYECTOS.mp4",
        "format": "mov,mp4,m4a,3gp,3g2,mj2",
        "fps": 60,
        "hasAudio": true,
        "height": 2160,
        "path": "F:\\WHERE THE ANIMALS CROSS - PROYECTOS.mp4",
        "size": 1807221847,
        "totalFrames": 56236,
        "width": 3840
    }
}
*/
