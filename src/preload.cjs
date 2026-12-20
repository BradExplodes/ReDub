const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  importFiles: (files) => ipcRenderer.invoke('packs:import', files.map((f) => webUtils.getPathForFile(f))),
  choosePacks: (kind) => ipcRenderer.invoke('packs:choose', kind),
  revealPacks: () => ipcRenderer.invoke('packs:reveal'),
  quit: () => ipcRenderer.invoke('window:quit'),
  isFullscreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  setFullscreen: (on) => ipcRenderer.invoke('window:set-fullscreen', on),
});
