'use strict';

const { ipcMain, app } = require('electron');
const C = require('./constants');
const { buildMainMenu } = require('./menus');

/**
 * Wires the renderer ↔ main channels. Every message is checked to come from
 * our own UI's top frame — never from the YouTube guest.
 */
function registerIpc(ctx) {
  const { player } = ctx;

  const fromHost = (event) => {
    const host = player.isAlive() ? player.win.webContents : null;
    return !!host && event.sender === host && event.senderFrame === host.mainFrame;
  };

  // The YouTube page's preload asks (once per page load) whether to block video ads.
  // Read-only, returns a single boolean, and only answers our own player guest.
  ipcMain.on('ft:guest-config', (event) => {
    const host = player.isAlive() ? player.win.webContents : null;
    const fromGuest = !!host && event.sender.getType() === 'webview' && event.sender.hostWebContents === host;
    event.returnValue = { adBlock: fromGuest ? !!player.store.get('adBlock') : false };
  });

  ipcMain.handle('ft:get-state', (event) => {
    if (!fromHost(event)) throw new Error('Unauthorized');
    return {
      ...player.snapshot(),
      initialUrl: player.initialUrl,
      partition: C.PARTITION,
      version: app.getVersion(),
      toolbarHeight: C.TOOLBAR_HEIGHT,
    };
  });

  const commands = {
    minimize: () => player.win.minimize(),
    close: () => app.quit(),
    'toggle-pin': () => player.toggleAlwaysOnTop(),
    'set-opacity': (value) => player.setOpacity(Number(value)),
    back: () => player.goBack(),
    forward: () => player.goForward(),
    reload: () => player.reload(),
    home: () => player.goHome(),
    'open-menu': (pos) => {
      const menu = buildMainMenu(ctx);
      player.setMenuOpen(true);
      menu.popup({
        window: player.win,
        x: Math.round(Number(pos?.x) || 0),
        y: Math.round(Number(pos?.y) || 0),
        callback: () => player.setMenuOpen(false),
      });
    },
  };

  ipcMain.on('ft:command', (event, name, arg) => {
    if (!fromHost(event) || !player.isAlive()) return;
    const fn = Object.prototype.hasOwnProperty.call(commands, name) ? commands[name] : null;
    if (fn) fn(arg);
  });
}

module.exports = { registerIpc };
