'use strict';

/**
 * Minimal, explicit bridge between the toolbar UI and the main process.
 * Only whitelisted commands can be sent; raw ipcRenderer is never exposed.
 */

const { contextBridge, ipcRenderer } = require('electron');

const COMMANDS = new Set([
  'minimize',
  'close',
  'toggle-pin',
  'set-opacity',
  'back',
  'forward',
  'reload',
  'home',
  'open-menu',
]);

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('floattube', {
  getState: () => ipcRenderer.invoke('ft:get-state'),

  command: (name, arg) => {
    if (COMMANDS.has(name)) ipcRenderer.send('ft:command', name, arg);
  },

  onState: (callback) => subscribe('ft:state', callback),
  onToolbarReveal: (callback) => subscribe('ft:toolbar-reveal', callback),
});
