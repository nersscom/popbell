const { contextBridge, ipcRenderer } = require('electron');

/** One function that takes one text is all the page gets from the app. */
contextBridge.exposeInMainWorld('PopbellHost', {
  postMessage: (text) => ipcRenderer.send('popbell', String(text)),
});
