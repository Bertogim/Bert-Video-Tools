const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ffmpeg', {
  newFolderNum: () => ipcRenderer.invoke('newFolderNum'),
  runFFmpeg: (command) => ipcRenderer.invoke('runFFmpeg', command),
  addJob: (table) => ipcRenderer.invoke('addJob', table),
  getVideoInfo: (videoPath) => ipcRenderer.invoke('getVideoInfo', videoPath),
  generateCompressionFFmpegCommands: (videoInfo, userSettings) => ipcRenderer.invoke('generateCompressionFFmpegCommands', videoInfo, userSettings)
});

contextBridge.exposeInMainWorld('electronAPI', {
    onProgress: (callback) => ipcRenderer.on('download-progress', callback)
});
