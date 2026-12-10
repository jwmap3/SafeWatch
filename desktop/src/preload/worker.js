'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('workerLink', {
  onSheet: (fn) => ipcRenderer.on('worker-sheet', (e, id, jpegs, labels, across, down) => fn(id, jpegs, labels, across, down)),
  done: (id, jpeg) => ipcRenderer.send('worker-done', id, jpeg),
  ready: () => ipcRenderer.send('worker-ready'),
});
