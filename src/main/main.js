'use strict';

/**
 * FloatTube — main process entry point.
 *
 *   main.js           app lifecycle, tray, global shortcut, single instance
 *   player-window.js  the frameless window + YouTube guest and all its behaviours
 *   security.js       session config, permissions, navigation/popup policy
 *   url-policy.js     which URLs stay in-app vs. open in the browser
 *   menus.js          toolbar/tray menu + page context menu
 *   actions.js        user actions shared by the menus
 *   keyboard.js       in-app keyboard shortcuts
 *   ipc.js            validated renderer ↔ main channels
 *   store.js          persistent, validated settings
 */

const { app, Menu, Tray, globalShortcut } = require('electron');
const C = require('./constants');
const { Store } = require('./store');
const { PlayerWindow } = require('./player-window');
const { Actions } = require('./actions');
const { AdBlock } = require('./adblock');
const { registerIpc } = require('./ipc');
const { attachShortcuts } = require('./keyboard');
const { buildMainMenu, buildContextMenu } = require('./menus');
const { applyEarlyHardening, configureSessions, installContentsGuards } = require('./security');
const { normalizeUserUrl, isYouTubeUrl } = require('./url-policy');

// --- Never let a stray rejected promise crash the app or pop an error dialog.
// (e.g. @ghostery/adblocker calls `executeJavaScript()` inside try/catch, which
// can't catch the returned promise when an ad-blocking scriptlet fails on a page.)
process.on('unhandledRejection', (reason) => {
  const msg = String(reason?.message || reason);
  if (/Script failed to execute/.test(msg)) return; // a page-side scriptlet failed — harmless
  console.error('[unhandledRejection]', reason);
});

// --- Single instance: a second launch focuses (and optionally loads a link in) the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  bootstrap();
}

function bootstrap() {
  app.setName(C.APP_NAME);
  if (process.platform === 'win32') app.setAppUserModelId(C.APP_ID);
  applyEarlyHardening();

  /** @type {{ player: PlayerWindow, actions: Actions, store: Store, adblock: AdBlock, tray: Tray | null, shortcutRegistered: boolean }} */
  const ctx = { player: null, actions: null, store: null, adblock: new AdBlock(), tray: null, shortcutRegistered: false };

  installContentsGuards({
    getHostContents: () => (ctx.player?.isAlive() ? ctx.player.win.webContents : null),
    openInPlayer: (url) => ctx.player?.loadUrl(url),
  });

  app.on('second-instance', (_event, argv) => {
    if (!ctx.player) return;
    const url = findUrlArg(argv);
    if (url) ctx.player.loadUrl(url);
    ctx.player.show();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null); // no hidden menu bar / stray default accelerators
    configureSessions();

    ctx.store = new Store();

    // Ad blocking must be active before YouTube's first request (cached engine loads in ms).
    if (ctx.store.get('adBlock')) {
      await ctx.adblock.ready();
      // If lists are still downloading, this finishes in the background.
      ctx.adblock.setEnabled(true).catch((err) => console.error('[adblock]', err));
    }

    ctx.player = new PlayerWindow(ctx.store);
    ctx.actions = new Actions(ctx.player);
    ctx.player.onSignInRejected = () => ctx.actions.offerBrowserSignIn();
    if (process.env.FLOATTUBE_SMOKE === '1') global.__floattube = ctx; // test hook (npm run smoke)

    registerIpc(ctx);
    createPlayer(ctx, resolveStartUrl(ctx.store, process.argv));
    createTray(ctx);
    registerGlobalShortcut(ctx);
  });

  // The UI's close button quits; there is exactly one window.
  app.on('window-all-closed', () => app.quit());

  app.on('activate', () => {
    // macOS dock click with no window open
    if (ctx.player && !ctx.player.isAlive()) createPlayer(ctx, C.HOME_URL);
    else ctx.player?.show();
  });

  app.on('before-quit', () => {
    ctx.player?.saveBoundsNow();
    ctx.store?.flush();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    ctx.tray?.destroy();
  });
}

function createPlayer(ctx, startUrl) {
  const win = ctx.player.create(startUrl);
  attachShortcuts(win.webContents, ctx);

  // Wire per-guest behaviour every time a <webview> attaches.
  win.webContents.on('did-attach-webview', (_e, guest) => {
    attachShortcuts(guest, ctx);
    guest.on('context-menu', (_ev, params) => {
      buildContextMenu(ctx, params).popup({ window: win });
    });
  });
}

function createTray(ctx) {
  try {
    const tray = new Tray(C.ICON_PATH);
    tray.setToolTip(C.APP_NAME);
    tray.on('click', () => ctx.player.toggleVisibility());
    // Build the menu on demand so checkmarks always reflect current state.
    tray.on('right-click', () => tray.popUpContextMenu(buildMainMenu(ctx, { includeVisibility: true })));
    ctx.tray = tray;
  } catch (err) {
    console.error('[tray] Could not create tray icon:', err);
  }
}

function registerGlobalShortcut(ctx) {
  try {
    ctx.shortcutRegistered = globalShortcut.register(C.TOGGLE_SHORTCUT, () => ctx.player.toggleVisibility());
  } catch (err) {
    ctx.shortcutRegistered = false;
    console.error('[shortcut] Registration failed:', err);
  }
  if (!ctx.shortcutRegistered) {
    console.warn(`[shortcut] ${C.TOGGLE_SHORTCUT} is in use by another application.`);
  }
}

/** A YouTube URL passed on the command line (e.g. "FloatTube.exe https://youtu.be/…"). */
function findUrlArg(argv) {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    const url = normalizeUserUrl(arg);
    if (url && /^(https?:\/\/|www\.|youtu|m\.youtube)/i.test(arg)) return url;
  }
  return null;
}

function resolveStartUrl(store, argv) {
  const fromArgs = findUrlArg(argv);
  if (fromArgs) return fromArgs;
  const last = store.get('lastUrl');
  if (store.get('restoreLastPage') && last && isYouTubeUrl(last)) return last;
  return C.HOME_URL;
}
