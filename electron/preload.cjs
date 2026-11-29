const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('monoxico', {
  invoke: (command, args = {}) => ipcRenderer.invoke('command', command, args),
  listen: (event, callback) => {
    const listener = (_event, payload) => callback({ payload });
    ipcRenderer.on(event, listener);
    return Promise.resolve(() => ipcRenderer.removeListener(event, listener));
  },
  emit: (event, payload) => ipcRenderer.send('renderer-event', event, payload),
  window: {
    close: () => ipcRenderer.invoke('window-control', 'close'),
    minimize: () => ipcRenderer.invoke('window-control', 'minimize'),
    startDragging: () => {},
    outerPosition: () => ipcRenderer.invoke('window-info', 'position'),
    outerSize: () => ipcRenderer.invoke('window-info', 'size'),
  },
  cursorPosition: () => ipcRenderer.invoke('cursor-position'),
});
