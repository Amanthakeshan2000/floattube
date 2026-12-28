'use strict';

const { BrowserWindow, screen } = require('electron');
const C = require('./constants');
const { isYouTubeUrl, isInAppUrl } = require('./url-policy');

const BORDER = 1; // CSS border around the whole UI (see styles.css)
const HOVER_POLL_MS = 80;
const TOOLBAR_HOT_ZONE = 8; // px from the top edge that reveals a hidden toolbar
const TOOLBAR_HIDE_DELAY = 450;
const OPACITY_PREVIEW_MS = 1500;
/**
 * In auto-hide mode the toolbar stays docked while a page loads, and for this
 * long afterwards. YouTube checks the browser once per page load, and rejects a
 * page that fills a frameless window edge to edge: the video then stops after
 * about 40 seconds with "Something went wrong". Hiding the toolbar later is fine.
 */
const TOOLBAR_DOCK_MS = 15_000;

/**
 * Owns the frameless BrowserWindow, the YouTube guest WebContents and every
 * window behaviour (pinning, opacity, auto-hide toolbar, 16:9 lock, state).
 * Emits a single state snapshot to the renderer whenever anything changes.
 */
class PlayerWindow {
  /**
   * @param {import('./store').Store} store
   */
  constructor(store) {
    this.store = store;
    /** @type {BrowserWindow | null} */
    this.win = null;
    /** @type {Electron.WebContents | null} */
    this.guest = null;
    this.pendingUrl = null;
    this.initialUrl = C.HOME_URL;

    this.nav = { canGoBack: false, canGoForward: false, loading: true, url: '', title: '', error: null };

    this.toolbarRevealed = false;
    this.toolbarHoldUntil = 0;
    this.toolbarDocked = true; // see TOOLBAR_DOCK_MS
    this.dockTimer = null;
    this.menuOpen = false;
    this.appliedOpacity = null;
    this.opacityPreviewUntil = 0;
    this.hoverTimer = null;

    this.htmlFullscreen = false; // video is fullscreen (in window or on screen)
    this.osFullscreenByVideo = false; // we made the window OS-fullscreen for the video

    this.boundsSaveTimer = null;
    this.crashTimes = [];
    this.stateQueued = false;
  }

  // ---------------------------------------------------------------------------
  // Creation
  // ---------------------------------------------------------------------------

  create(initialUrl) {
    this.initialUrl = initialUrl || C.HOME_URL;
    const s = this.store.all();
    const bounds = this.resolveInitialBounds(s.bounds);

    this.win = new BrowserWindow({
      ...bounds,
      minWidth: C.MIN_SIZE.width,
      minHeight: C.MIN_SIZE.height,
      frame: false,
      show: false,
      resizable: true,
      maximizable: true,
      fullscreenable: true,
      alwaysOnTop: s.alwaysOnTop,
      skipTaskbar: false,
      backgroundColor: '#0f0f0f',
      title: C.APP_NAME,
      icon: C.ICON_PATH,
      webPreferences: {
        preload: C.PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true,
        spellcheck: false,
        backgroundThrottling: false,
        // Video fullscreen fills the window instead of resizing it (see fullscreenMode).
        disableHtmlFullscreenWindowResize: true,
      },
    });

    const win = this.win;
    if (s.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    this.applyOpacity(s.opacity);

    win.loadFile(C.RENDERER_HTML);

    win.once('ready-to-show', () => {
      win.show();
      if (s.autoHideToolbar) this.revealToolbarBriefly();
    });

    win.webContents.on('did-attach-webview', (_e, guest) => this.attachGuest(guest));

    // Persist position/size (debounced) — never while maximized/fullscreen.
    win.on('move', () => this.scheduleBoundsSave());
    win.on('resize', () => this.scheduleBoundsSave());
    win.on('close', () => this.saveBoundsNow());

    // Windows can silently drop "topmost" after minimize/restore or hide/show.
    const reassertTop = () => {
      if (this.store.get('alwaysOnTop')) win.setAlwaysOnTop(true, 'floating');
    };
    win.on('show', reassertTop);
    win.on('restore', reassertTop);

    win.on('will-resize', (event, newBounds) => this.enforceAspect(event, newBounds));

    // --- Video fullscreen (YouTube's fullscreen button, "f" key, double-click) ---
    // `disableHtmlFullscreenWindowResize` makes the video fill the window at its
    // current size by default. In "screen" mode we take the window OS-fullscreen
    // ourselves, and undo that on exit.
    win.on('enter-html-full-screen', () => {
      if (this.htmlFullscreen) return; // Electron may emit this twice
      this.htmlFullscreen = true;
      this.setToolbarRevealed(false);
      if (this.store.get('fullscreenMode') === 'screen') this.enterOsFullscreenForVideo();
      this.emitState();
    });
    win.on('leave-html-full-screen', () => {
      if (!this.htmlFullscreen) return;
      this.htmlFullscreen = false;
      this.leaveOsFullscreenForVideo();
      this.emitState();
    });
    win.on('enter-full-screen', () => this.emitState());
    win.on('leave-full-screen', () => {
      // Left OS fullscreen some other way (e.g. Win+↓) while the video was fullscreen → exit both.
      if (this.osFullscreenByVideo) {
        this.osFullscreenByVideo = false;
        if (this.htmlFullscreen) this.exitVideoFullscreen();
      }
      reassertTop();
      this.emitState();
    });

    // Mouse back/forward buttons and keyboard media "browser" keys.
    win.on('app-command', (_e, cmd) => {
      if (cmd === 'browser-backward') this.goBack();
      else if (cmd === 'browser-forward') this.goForward();
    });

    win.on('closed', () => {
      this.stopHoverWatcher();
      clearTimeout(this.dockTimer);
      this.win = null;
      this.guest = null;
    });

    this.syncHoverWatcher();
    return win;
  }

  isAlive() {
    return !!this.win && !this.win.isDestroyed();
  }

  guestAlive() {
    return !!this.guest && !this.guest.isDestroyed();
  }

  // ---------------------------------------------------------------------------
  // Guest (YouTube) WebContents
  // ---------------------------------------------------------------------------

  attachGuest(guest) {
    this.guest = guest;
    this.applyZoom();

    const refreshHistory = () => {
      if (!this.guestAlive()) return;
      this.nav.canGoBack = guest.navigationHistory.canGoBack();
      this.nav.canGoForward = guest.navigationHistory.canGoForward();
    };

    const onCommitted = (url) => {
      this.nav.url = url;
      // Google refused sign-in inside the player → offer the external-browser route.
      if (/^https:\/\/accounts\.google\.[a-z.]+\/(v3\/)?signin\/rejected/i.test(url)) this.onSignInRejected?.();
      refreshHistory();
      if (isYouTubeUrl(url)) this.store.set('lastUrl', url);
      this.emitState();
    };

    guest.on('did-start-loading', () => {
      this.nav.loading = true;
      this.emitState();
    });
    guest.on('did-stop-loading', () => {
      this.nav.loading = false;
      refreshHistory();
      this.emitState();
    });
    guest.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.dockToolbar();
      if (this.nav.error) {
        this.nav.error = null;
        this.emitState();
      }
    });
    guest.on('did-finish-load', () => this.undockToolbarSoon());
    guest.on('did-navigate', (_e, url) => {
      this.applyZoom();
      onCommitted(url);
    });
    guest.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) onCommitted(url);
    });
    guest.on('page-title-updated', (_e, title) => {
      this.nav.title = cleanTitle(title);
      this.emitState();
    });
    guest.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // -3 = ERR_ABORTED: normal when a navigation is superseded.
      if (!isMainFrame || errorCode === -3) return;
      this.nav.error = { code: errorCode, description: errorDescription, url: validatedURL };
      this.nav.loading = false;
      this.emitState();
    });

    // Self-heal if the YouTube renderer crashes (but avoid a crash loop).
    guest.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const now = Date.now();
      this.crashTimes = this.crashTimes.filter((t) => now - t < 60_000).concat(now);
      if (this.crashTimes.length > 3) {
        this.nav.error = { code: 'crashed', description: 'The player stopped responding.', url: this.nav.url };
        this.emitState();
        return;
      }
      setTimeout(() => this.guestAlive() && guest.reload(), 1000);
    });

    guest.on('destroyed', () => {
      if (this.guest === guest) this.guest = null;
    });

    if (this.pendingUrl) {
      const url = this.pendingUrl;
      this.pendingUrl = null;
      guest.loadURL(url);
    }
  }

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------

  goBack() {
    if (this.guestAlive() && this.guest.navigationHistory.canGoBack()) this.guest.navigationHistory.goBack();
  }

  goForward() {
    if (this.guestAlive() && this.guest.navigationHistory.canGoForward()) this.guest.navigationHistory.goForward();
  }

  reload(ignoreCache = false) {
    if (!this.guestAlive()) return;
    // After a failed load, reload() would re-show the error page; load the intended URL instead.
    const failedUrl = this.nav.error?.url;
    this.nav.error = null;
    if (failedUrl && isInAppUrl(failedUrl)) this.guest.loadURL(failedUrl);
    else if (ignoreCache) this.guest.reloadIgnoringCache();
    else this.guest.reload();
    this.emitState();
  }

  goHome() {
    this.loadUrl(C.HOME_URL);
  }

  loadUrl(url) {
    if (!isInAppUrl(url)) return;
    if (this.guestAlive()) this.guest.loadURL(url);
    else this.pendingUrl = url;
  }

  // ---------------------------------------------------------------------------
  // Visibility
  // ---------------------------------------------------------------------------

  show() {
    if (!this.isAlive()) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
    if (this.guestAlive()) this.guest.focus();
  }

  hide() {
    if (this.isAlive()) this.win.hide();
  }

  toggleVisibility() {
    if (!this.isAlive()) return;
    if (this.win.isVisible() && !this.win.isMinimized()) this.hide();
    else this.show();
  }

  isShown() {
    return this.isAlive() && this.win.isVisible() && !this.win.isMinimized();
  }

  // ---------------------------------------------------------------------------
  // Settings-backed behaviours
  // ---------------------------------------------------------------------------

  setAlwaysOnTop(on) {
    this.store.set('alwaysOnTop', !!on);
    if (this.isAlive()) this.win.setAlwaysOnTop(!!on, 'floating');
    this.emitState();
  }

  toggleAlwaysOnTop() {
    this.setAlwaysOnTop(!this.store.get('alwaysOnTop'));
  }

  /** Called continuously while the slider moves — window previews the value. */
  setOpacity(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    this.store.set('opacity', value);
    this.opacityPreviewUntil = Date.now() + OPACITY_PREVIEW_MS;
    this.applyOpacity(this.store.get('opacity'));
    this.syncHoverWatcher();
    this.emitState();
  }

  nudgeOpacity(delta) {
    this.setOpacity(Math.round((this.store.get('opacity') + delta) * 100) / 100);
  }

  setOpaqueOnHover(on) {
    this.store.set('opaqueOnHover', !!on);
    this.applyOpacity(this.store.get('opacity'));
    this.syncHoverWatcher();
    this.emitState();
  }

  setAutoHideToolbar(on) {
    this.store.set('autoHideToolbar', !!on);
    this.toolbarRevealed = false;
    if (on) this.revealToolbarBriefly();
    this.syncHoverWatcher();
    this.snapToAspect();
    this.emitState();
  }

  setAspectLock(on) {
    this.store.set('aspectLock', !!on);
    this.snapToAspect();
    this.emitState();
  }

  /** 'window' = fullscreen video fills the player window; 'screen' = the whole monitor. */
  setFullscreenMode(mode) {
    if (!this.store.set('fullscreenMode', mode)) return;
    // Apply immediately if a video is fullscreen right now.
    if (this.htmlFullscreen) {
      if (mode === 'screen') this.enterOsFullscreenForVideo();
      else this.leaveOsFullscreenForVideo();
    }
    this.emitState();
  }

  enterOsFullscreenForVideo() {
    if (!this.isAlive() || this.win.isFullScreen()) return;
    this.osFullscreenByVideo = true;
    this.win.setFullScreen(true);
  }

  leaveOsFullscreenForVideo() {
    if (!this.osFullscreenByVideo) return;
    this.osFullscreenByVideo = false;
    if (this.isAlive() && this.win.isFullScreen()) this.win.setFullScreen(false);
  }

  /** Asks the page to leave fullscreen (same as pressing Esc). */
  exitVideoFullscreen() {
    const js = 'document.fullscreenElement ? document.exitFullscreen().then(() => true) : false';
    if (this.guestAlive()) this.guest.executeJavaScript(js, true).catch(() => {});
    if (this.isAlive()) this.win.webContents.executeJavaScript(js, true).catch(() => {});
  }

  isAnyFullscreen() {
    return this.isAlive() && (this.htmlFullscreen || this.win.isFullScreen());
  }

  setRestoreLastPage(on) {
    this.store.set('restoreLastPage', !!on);
    this.emitState();
  }

  // --- Zoom -------------------------------------------------------------------

  applyZoom() {
    if (this.guestAlive()) this.guest.setZoomFactor(this.store.get('zoomFactor'));
  }

  zoomBy(delta) {
    this.setZoom(this.store.get('zoomFactor') + delta);
  }

  setZoom(factor) {
    this.store.set('zoomFactor', factor);
    this.applyZoom();
    this.emitState();
  }

  // ---------------------------------------------------------------------------
  // Opacity / hover / auto-hide toolbar
  //
  // Mouse events are unreliable here: the <webview> swallows them and Windows
  // treats drag regions as non-client area. So we poll the cursor position from
  // the main process — cheap, and correct regardless of what is under it.
  // ---------------------------------------------------------------------------

  applyOpacity(value) {
    if (!this.isAlive() || this.appliedOpacity === value) return;
    this.appliedOpacity = value;
    this.win.setOpacity(value);
  }

  needsHoverWatcher() {
    const s = this.store.all();
    return s.autoHideToolbar || (s.opaqueOnHover && s.opacity < 1);
  }

  syncHoverWatcher() {
    if (this.isAlive() && this.needsHoverWatcher()) {
      if (!this.hoverTimer) this.hoverTimer = setInterval(() => this.hoverTick(), HOVER_POLL_MS);
    } else {
      this.stopHoverWatcher();
    }
  }

  stopHoverWatcher() {
    clearInterval(this.hoverTimer);
    this.hoverTimer = null;
  }

  hoverTick() {
    if (!this.isAlive()) return this.stopHoverWatcher();
    const s = this.store.all();
    const now = Date.now();
    const shown = this.isShown();
    const b = this.win.getBounds();
    const p = screen.getCursorScreenPoint();
    const inside = shown && p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    const relY = p.y - b.y;

    // Auto-hide toolbar
    if (s.autoHideToolbar && !this.isAnyFullscreen()) {
      if (!this.toolbarRevealed) {
        if (inside && relY <= TOOLBAR_HOT_ZONE) this.setToolbarRevealed(true);
      } else {
        const inZone = inside && relY <= C.TOOLBAR_HEIGHT + 6;
        if (inZone || this.menuOpen) this.toolbarHoldUntil = Math.max(this.toolbarHoldUntil, now + TOOLBAR_HIDE_DELAY);
        else if (now > this.toolbarHoldUntil) this.setToolbarRevealed(false);
      }
    }

    // Opaque on hover (paused briefly while the user is dragging the slider)
    if (s.opaqueOnHover && s.opacity < 1 && now > this.opacityPreviewUntil) {
      this.applyOpacity(inside || this.menuOpen ? 1 : s.opacity);
    }
  }

  /** Keeps the toolbar docked above the page while it loads, even in auto-hide mode. */
  dockToolbar() {
    clearTimeout(this.dockTimer);
    if (this.toolbarDocked) return;
    this.toolbarDocked = true;
    this.emitState();
  }

  undockToolbarSoon() {
    clearTimeout(this.dockTimer);
    this.dockTimer = setTimeout(() => {
      this.toolbarDocked = false;
      this.emitState();
    }, TOOLBAR_DOCK_MS);
  }

  setToolbarRevealed(on) {
    if (this.toolbarRevealed === on) return;
    this.toolbarRevealed = on;
    if (this.isAlive()) this.win.webContents.send('ft:toolbar-reveal', on);
  }

  revealToolbarBriefly(ms = 2000) {
    this.toolbarRevealed = false;
    this.setToolbarRevealed(true);
    this.toolbarHoldUntil = Date.now() + ms;
  }

  setMenuOpen(open) {
    this.menuOpen = open;
    if (!open) this.toolbarHoldUntil = Date.now() + TOOLBAR_HIDE_DELAY;
  }

  // ---------------------------------------------------------------------------
  // 16:9 aspect lock
  // ---------------------------------------------------------------------------

  /** Window height for a given width so the video area is exactly 16:9. */
  heightForWidth(width) {
    const chrome = BORDER * 2 + (this.store.get('autoHideToolbar') ? 0 : C.TOOLBAR_HEIGHT);
    return Math.round((width - BORDER * 2) / C.ASPECT_RATIO) + chrome;
  }

  widthForHeight(height) {
    const chrome = BORDER * 2 + (this.store.get('autoHideToolbar') ? 0 : C.TOOLBAR_HEIGHT);
    return Math.round((height - chrome) * C.ASPECT_RATIO) + BORDER * 2;
  }

  /**
   * Keeps the video area at exactly 16:9 while the user drags any edge/corner.
   * (Electron's native setAspectRatio misapplies `extraSize` on Windows, so the
   * constraint is computed here, excluding the border and docked toolbar.)
   */
  enforceAspect(event, next) {
    if (!this.store.get('aspectLock') || !this.isAlive() || this.win.isFullScreen()) return;
    const cur = this.win.getBounds();

    // Which dimension is the user driving? Works for every edge and corner.
    const dw = Math.abs(next.width - cur.width);
    const dh = Math.abs(next.height - cur.height);
    // Smallest 16:9 size that satisfies both minimum width and minimum height.
    const minWidth = Math.max(C.MIN_SIZE.width, this.widthForHeight(C.MIN_SIZE.height));
    const width = Math.max(dh > dw ? this.widthForHeight(next.height) : next.width, minWidth);
    const height = this.heightForWidth(width);

    // Keep the edges opposite to the ones being dragged anchored.
    const x = next.x !== cur.x ? next.x + next.width - width : next.x;
    const y = next.y !== cur.y ? next.y + next.height - height : next.y;

    event.preventDefault();
    if (width !== cur.width || height !== cur.height || x !== cur.x || y !== cur.y) {
      this.win.setBounds({ x, y, width, height });
    }
  }

  /** Snaps the current size to 16:9 (when the lock or toolbar mode changes). */
  snapToAspect() {
    if (!this.store.get('aspectLock') || !this.isAlive()) return;
    if (this.win.isFullScreen() || this.win.isMaximized()) return;
    const b = this.win.getBounds();
    const minWidth = Math.max(C.MIN_SIZE.width, this.widthForHeight(C.MIN_SIZE.height));
    const width = Math.max(b.width, minWidth);
    const height = this.heightForWidth(width);
    if (width !== b.width || height !== b.height) this.win.setBounds({ ...b, width, height });
  }

  // ---------------------------------------------------------------------------
  // Placement & persistence
  // ---------------------------------------------------------------------------

  resolveInitialBounds(saved) {
    if (saved && isMostlyVisible(saved)) {
      const wa = screen.getDisplayMatching(saved).workArea;
      return {
        x: saved.x,
        y: saved.y,
        width: Math.min(Math.max(saved.width, C.MIN_SIZE.width), wa.width),
        height: Math.min(Math.max(saved.height, C.MIN_SIZE.height), wa.height),
      };
    }
    return cornerBounds('bottom-right', C.DEFAULT_SIZE);
  }

  moveToCorner(corner) {
    if (!this.isAlive()) return;
    if (this.win.isMaximized()) this.win.unmaximize();
    const b = this.win.getBounds();
    const display = screen.getDisplayMatching(b);
    this.win.setBounds(cornerBounds(corner, b, display));
  }

  resetBounds() {
    if (!this.isAlive()) return;
    if (this.win.isFullScreen()) this.win.setFullScreen(false);
    if (this.win.isMaximized()) this.win.unmaximize();
    const size = { width: C.DEFAULT_SIZE.width, height: C.DEFAULT_SIZE.height };
    if (this.store.get('aspectLock')) size.height = this.heightForWidth(size.width);
    this.win.setBounds(cornerBounds('bottom-right', size));
    this.show();
  }

  scheduleBoundsSave() {
    clearTimeout(this.boundsSaveTimer);
    this.boundsSaveTimer = setTimeout(() => this.saveBoundsNow(), 300);
  }

  saveBoundsNow() {
    clearTimeout(this.boundsSaveTimer);
    if (!this.isAlive()) return;
    if (this.win.isFullScreen() || this.win.isMinimized()) return;
    this.store.set('bounds', this.win.isMaximized() ? this.win.getNormalBounds() : this.win.getBounds());
  }

  // ---------------------------------------------------------------------------
  // Renderer state
  // ---------------------------------------------------------------------------

  snapshot() {
    const s = this.store.all();
    return {
      settings: {
        alwaysOnTop: s.alwaysOnTop,
        opacity: s.opacity,
        opaqueOnHover: s.opaqueOnHover,
        autoHideToolbar: s.autoHideToolbar,
        aspectLock: s.aspectLock,
        restoreLastPage: s.restoreLastPage,
        zoomFactor: s.zoomFactor,
        fullscreenMode: s.fullscreenMode,
      },
      nav: { ...this.nav },
      fullscreen: this.isAnyFullscreen(),
      toolbarRevealed: this.toolbarRevealed,
      toolbarDocked: this.toolbarDocked,
    };
  }

  /** Coalesces bursts of changes into one IPC message per tick. */
  emitState() {
    if (this.stateQueued) return;
    this.stateQueued = true;
    setImmediate(() => {
      this.stateQueued = false;
      if (this.isAlive()) this.win.webContents.send('ft:state', this.snapshot());
    });
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function cleanTitle(title) {
  return String(title || '')
    .replace(/^\(\d+\)\s*/, '') // notification counter, e.g. "(3) "
    .replace(/\s*-\s*YouTube$/, '')
    .trim();
}

/** At least a grabbable chunk of the window must be on some display. */
function isMostlyVisible(b) {
  return screen.getAllDisplays().some(({ workArea: wa }) => {
    const ix = Math.min(b.x + b.width, wa.x + wa.width) - Math.max(b.x, wa.x);
    const iy = Math.min(b.y + b.height, wa.y + wa.height) - Math.max(b.y, wa.y);
    return ix >= 120 && iy >= 48;
  });
}

function cornerBounds(corner, size, display = screen.getPrimaryDisplay()) {
  const wa = display.workArea;
  const m = C.SCREEN_MARGIN;
  const width = Math.min(size.width, wa.width - m * 2);
  const height = Math.min(size.height, wa.height - m * 2);
  const left = wa.x + m;
  const top = wa.y + m;
  const right = wa.x + wa.width - width - m;
  const bottom = wa.y + wa.height - height - m;
  const map = {
    'top-left': [left, top],
    'top-right': [right, top],
    'bottom-left': [left, bottom],
    'bottom-right': [right, bottom],
  };
  const [x, y] = map[corner] || map['bottom-right'];
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

module.exports = { PlayerWindow };
