'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('modelSettings', {
  load: () => ipcRenderer.invoke('fold:model-settings', 'load'),
  approve: (config, key) => ipcRenderer.invoke('fold:model-settings', 'approve', config, key),
});
