'use strict';

const { app, Menu, clipboard } = require('electron');
const C = require('./constants');
const { isInAppUrl, isSafeExternalUrl, unwrapRedirect } = require('./url-policy');
const { openExternal } = require('./security');

/**
 * Main settings menu — used by the toolbar "⋯" button and the tray icon.
 * @param {{ player: import('./player-window').PlayerWindow,
 *           actions: import('./actions').Actions,
 *           shortcutRegistered: boolean }} ctx
 * @param {{ includeVisibility?: boolean }} [opts]
 */
function buildMainMenu(ctx, { includeVisibility = false } = {}) {
  const { player, actions } = ctx;
  const s = player.store.all();
  const hasVideo = !!actions.currentVideoId;
  const zoomPct = Math.round(s.zoomFactor * 100);

  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [];

  if (includeVisibility) {
    template.push(
      {
        label: player.isShown() ? 'Hide player' : 'Show player',
        accelerator: ctx.shortcutRegistered ? C.TOGGLE_SHORTCUT : undefined,
        registerAccelerator: false,
        click: () => player.toggleVisibility(),
      },
      { label: 'Play / Pause', enabled: hasVideo, click: () => actions.togglePlayback() },
      { type: 'separator' },
    );
  }

  template.push(
    {
      label: 'Always on top',
      type: 'checkbox',
      checked: s.alwaysOnTop,
      click: () => player.toggleAlwaysOnTop(),
    },
    {
      label: 'Auto-hide toolbar',
      type: 'checkbox',
      checked: s.autoHideToolbar,
      click: () => player.setAutoHideToolbar(!s.autoHideToolbar),
    },
    {
      label: 'Lock 16:9 aspect ratio',
      type: 'checkbox',
      checked: s.aspectLock,
      click: () => player.setAspectLock(!s.aspectLock),
    },
    {
      label: 'Block ads',
      type: 'checkbox',
      checked: s.adBlock,
      click: async (item) => {
        player.store.set('adBlock', item.checked);
        await ctx.adblock.setEnabled(item.checked).catch((err) => console.error('[adblock]', err));
        player.reload(); // apply to the current page
      },
    },
    {
      label: 'Fullscreen button',
      submenu: [
        {
          label: 'Fills the player window',
          type: 'radio',
          checked: s.fullscreenMode === 'window',
          click: () => player.setFullscreenMode('window'),
        },
        {
          label: 'Fills the entire screen',
          type: 'radio',
          checked: s.fullscreenMode === 'screen',
          click: () => player.setFullscreenMode('screen'),
        },
      ],
    },
    {
      label: 'Opacity',
      submenu: [
        ...[100, 90, 80, 70, 60, 50, 40].map((pct) => ({
          label: `${pct}%`,
          type: 'radio',
          checked: Math.round(s.opacity * 100) === pct,
          click: () => player.setOpacity(pct / 100),
        })),
        { type: 'separator' },
        {
          label: 'Fully opaque while hovered',
          type: 'checkbox',
          checked: s.opaqueOnHover,
          click: () => player.setOpaqueOnHover(!s.opaqueOnHover),
        },
      ],
    },
    {
      label: `Zoom (${zoomPct}%)`,
      submenu: [
        { label: 'Zoom in', accelerator: 'Ctrl+=', registerAccelerator: false, click: () => player.zoomBy(C.ZOOM_STEP) },
        { label: 'Zoom out', accelerator: 'Ctrl+-', registerAccelerator: false, click: () => player.zoomBy(-C.ZOOM_STEP) },
        { label: 'Reset zoom', accelerator: 'Ctrl+0', registerAccelerator: false, click: () => player.setZoom(1) },
      ],
    },
    {
      label: 'Move to corner',
      submenu: [
        { label: 'Top left', click: () => player.moveToCorner('top-left') },
        { label: 'Top right', click: () => player.moveToCorner('top-right') },
        { label: 'Bottom left', click: () => player.moveToCorner('bottom-left') },
        { label: 'Bottom right', click: () => player.moveToCorner('bottom-right') },
        { type: 'separator' },
        { label: 'Reset size and position', click: () => player.resetBounds() },
      ],
    },
    { type: 'separator' },
    { label: 'Open link from clipboard', click: () => actions.openFromClipboard() },
    { label: 'Copy video link', enabled: hasVideo, click: () => actions.copyLink() },
    { label: 'Copy video link at current time', enabled: hasVideo, click: () => actions.copyLink({ withTime: true }) },
    {
      label: 'Continue in browser',
      enabled: !!actions.currentUrl,
      click: () => actions.openInBrowser(),
    },
    { type: 'separator' },
    {
      label: actions.signInBrowser ? `Sign in with ${actions.signInBrowser.name}…` : 'Sign in with a browser…',
      enabled: !!actions.signInBrowser && !actions.signInRunning,
      click: () => actions.signInWithBrowser(),
    },
    {
      label: 'Settings',
      submenu: [
        {
          label: 'Reopen last page on startup',
          type: 'checkbox',
          checked: s.restoreLastPage,
          click: () => player.setRestoreLastPage(!s.restoreLastPage),
        },
        {
          label: 'Launch at startup',
          type: 'checkbox',
          visible: actions.canLaunchAtStartup,
          checked: actions.launchAtStartup,
          click: (item) => actions.setLaunchAtStartup(item.checked),
        },
        { type: 'separator' },
        { label: 'Sign out and clear data…', click: () => actions.clearBrowsingData() },
      ],
    },
    { label: `About ${C.APP_NAME}`, click: () => actions.showAbout() },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  );

  return Menu.buildFromTemplate(template);
}

/**
 * Right-click menu inside the YouTube page (Electron has none by default).
 * @param {Electron.ContextMenuParams} params
 */
function buildContextMenu(ctx, params) {
  const { player, actions } = ctx;
  const guest = player.guest;
  const flags = params.editFlags || {};
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const t = [];

  if (params.linkURL) {
    const link = unwrapRedirect(params.linkURL);
    if (isInAppUrl(link)) t.push({ label: 'Open link here', click: () => player.loadUrl(link) });
    if (isSafeExternalUrl(link)) t.push({ label: 'Open link in browser', click: () => openExternal(link) });
    t.push({ label: 'Copy link address', click: () => clipboard.writeText(link) }, { type: 'separator' });
  }

  if (params.isEditable) {
    t.push(
      { label: 'Undo', role: 'undo', enabled: flags.canUndo },
      { label: 'Redo', role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { label: 'Cut', role: 'cut', enabled: flags.canCut },
      { label: 'Copy', role: 'copy', enabled: flags.canCopy },
      { label: 'Paste', role: 'paste', enabled: flags.canPaste },
      { label: 'Select all', role: 'selectAll', enabled: flags.canSelectAll },
      { type: 'separator' },
    );
  } else if (params.selectionText && params.selectionText.trim()) {
    t.push({ label: 'Copy', role: 'copy', enabled: flags.canCopy !== false }, { type: 'separator' });
  }

  t.push(
    { label: 'Back', enabled: player.nav.canGoBack, click: () => player.goBack() },
    { label: 'Forward', enabled: player.nav.canGoForward, click: () => player.goForward() },
    { label: 'Reload', click: () => player.reload() },
  );

  if (actions.currentVideoId) {
    t.push(
      { type: 'separator' },
      { label: 'Copy video link', click: () => actions.copyLink() },
      { label: 'Copy video link at current time', click: () => actions.copyLink({ withTime: true }) },
      { label: 'Continue in browser', click: () => actions.openInBrowser() },
    );
  }

  if (!app.isPackaged && guest && !guest.isDestroyed()) {
    t.push(
      { type: 'separator' },
      { label: 'Inspect element', click: () => guest.inspectElement(params.x, params.y) },
    );
  }

  return Menu.buildFromTemplate(t);
}

module.exports = { buildMainMenu, buildContextMenu };
