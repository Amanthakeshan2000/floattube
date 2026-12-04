'use strict';

/**
 * In-app keyboard shortcuts.
 *
 * Key presses inside the <webview> never reach the host page, so we intercept
 * them in the main process with `before-input-event` on both WebContents.
 * Only browser-style chords are bound, so YouTube's own single-key shortcuts
 * (k, j, l, f, m, c, Shift+N, Shift+P …) keep working untouched.
 */

const { app } = require('electron');
const C = require('./constants');

/**
 * @param {Electron.Input} input
 * @returns {string | null} command name
 */
function resolve(input) {
  if (input.type !== 'keyDown') return null;
  const ctrl = input.control || input.meta;
  const { alt, shift } = input;
  const key = input.key;
  const code = input.code;

  if (alt && !ctrl && key === 'ArrowLeft') return 'back';
  if (alt && !ctrl && key === 'ArrowRight') return 'forward';
  if (alt && !ctrl && key === 'Home') return 'home';
  if (key === 'BrowserBack') return 'back';
  if (key === 'BrowserForward') return 'forward';
  if (key === 'BrowserHome') return 'home';

  if (key === 'F5' && !ctrl) return 'reload';
  if ((key === 'F5' && ctrl) || (ctrl && shift && code === 'KeyR')) return 'hard-reload';
  if (ctrl && !shift && code === 'KeyR') return 'reload';

  if (ctrl && !alt && (code === 'Equal' || code === 'NumpadAdd' || key === '+' || key === '=')) return 'zoom-in';
  if (ctrl && !alt && (code === 'Minus' || code === 'NumpadSubtract' || key === '-')) return 'zoom-out';
  if (ctrl && !alt && (code === 'Digit0' || code === 'Numpad0')) return 'zoom-reset';

  if (ctrl && shift && code === 'KeyT') return 'toggle-pin';
  if (ctrl && alt && !shift && code === 'ArrowUp') return 'opacity-up';
  if (ctrl && alt && !shift && code === 'ArrowDown') return 'opacity-down';

  if (!app.isPackaged && (key === 'F12' || (ctrl && shift && code === 'KeyI'))) return 'devtools';

  return null;
}

/**
 * @param {Electron.WebContents} contents
 * @param {{ player: import('./player-window').PlayerWindow, actions: import('./actions').Actions }} ctx
 */
function attachShortcuts(contents, ctx) {
  const { player } = ctx;
  contents.on('before-input-event', (event, input) => {
    const cmd = resolve(input);
    if (!cmd) return;
    event.preventDefault();
    switch (cmd) {
      case 'back': return player.goBack();
      case 'forward': return player.goForward();
      case 'home': return player.goHome();
      case 'reload': return player.reload();
      case 'hard-reload': return player.reload(true);
      case 'zoom-in': return player.zoomBy(C.ZOOM_STEP);
      case 'zoom-out': return player.zoomBy(-C.ZOOM_STEP);
      case 'zoom-reset': return player.setZoom(1);
      case 'toggle-pin': return player.toggleAlwaysOnTop();
      case 'opacity-up': return player.nudgeOpacity(0.1);
      case 'opacity-down': return player.nudgeOpacity(-0.1);
      case 'devtools': {
        const target = player.guestAlive() ? player.guest : contents;
        return target.isDevToolsOpened() ? target.closeDevTools() : target.openDevTools({ mode: 'detach' });
      }
      default:
        return undefined;
    }
  });
}

module.exports = { attachShortcuts };
