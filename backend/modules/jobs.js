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

// At startup: reset inconsistent jobs
//TODO: ask the user
(function initJob() {
  /*
  let queue = storage.get('jobQueue') || [];
  let updated = false;
  for (const job of queue) {
    if (job.status === 'processing') {
      job.status = 'pending';
      job.updatedAt = getCurrentDateISO();
      updated = true;
    }
  }
  if (updated) storage.set('jobQueue', queue);
  */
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
  let queue = storage.get('jobQueue') || [];

  for (const job of queue) {
    if (job.status === 'pending') {
      // TODO: implement command spawning + advancing currentCommandIndex
      // Only one command runs at a time per job, but jobs are parallel
      job.status = 'processing';
      job.updatedAt = getCurrentDateISO();
      console.log(`Processing job ${job.id}, command #${job.currentCommandIndex}`);
      runCommand(job.table.id, job.table.commands[job.currentCommandIndex].command)
    }
  }

  storage.set('jobQueue', queue);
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
