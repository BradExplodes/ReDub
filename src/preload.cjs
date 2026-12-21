const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  importFiles: (files) => ipcRenderer.invoke('packs:import', files.map((f) => webUtils.getPathForFile(f))),
  importPacks: (paths) => ipcRenderer.invoke('packs:import', paths),
  pickPacks: (kind) => ipcRenderer.invoke('packs:pick', kind),
  revealPacks: () => ipcRenderer.invoke('packs:reveal'),
  openSite: (url) => ipcRenderer.invoke('site:open', url),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  cancelUpdate: () => ipcRenderer.invoke('update:cancel'),
  onUpdateProgress: (tell) => ipcRenderer.on('update:progress', (_, share) => tell(share)),
  isFullscreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  setFullscreen: (on) => ipcRenderer.invoke('window:set-fullscreen', on),
  onFullscreen: (tell) => ipcRenderer.on('window:fullscreen', (_, on) => tell(on)),
  /** Resolves with where the next download was saved, or null if it was cancelled. */
  nextDownload: () => new Promise((resolve) => ipcRenderer.once('download:done', (_, file) => resolve(file))),
});
