'use strict';

/**
 * User-facing actions shared by the toolbar menu, tray menu and context menu.
 */

const { app, clipboard, dialog, session } = require('electron');
const C = require('./constants');
const { getVideoId, buildShareUrl, normalizeUserUrl, isSafeExternalUrl } = require('./url-policy');
const { openExternal } = require('./security');
const { findBrowser, signInWithBrowser, SignInCancelled } = require('./browser-signin');

const VIDEO_JS = `(() => {
  const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
  return v ? { time: v.currentTime || 0, paused: v.paused } : null;
})()`;
const PAUSE_JS = `(() => {
  const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
  if (v && !v.paused) v.pause();
})()`;
const TOGGLE_PLAY_JS = `(() => {
  const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
  if (!v) return;
  if (v.paused) v.play().catch(() => {}); else v.pause();
})()`;

class Actions {
  /** @param {import('./player-window').PlayerWindow} player */
  constructor(player) {
    this.player = player;
    this.signInRunning = false;
    this.lastRejectOffer = 0;
  }

  get currentUrl() {
    return this.player.nav.url || '';
  }

  get currentVideoId() {
    return getVideoId(this.currentUrl);
  }

  async videoState() {
    if (!this.player.guestAlive()) return null;
    try {
      return await this.player.guest.executeJavaScript(VIDEO_JS, true);
    } catch {
      return null;
    }
  }

  async copyLink({ withTime = false } = {}) {
    const id = this.currentVideoId;
    if (!id) {
      if (this.currentUrl) clipboard.writeText(this.currentUrl);
      return;
    }
    const time = withTime ? (await this.videoState())?.time || 0 : 0;
    clipboard.writeText(buildShareUrl(id, time));
  }

  /** "Continue in browser": pause here, open the same video at the same second. */
  async openInBrowser() {
    const id = this.currentVideoId;
    if (!id) {
      if (isSafeExternalUrl(this.currentUrl)) openExternal(this.currentUrl);
      return;
    }
    const state = await this.videoState();
    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', id);
    if (state && state.time >= 1) url.searchParams.set('t', `${Math.floor(state.time)}s`);
    this.togglePlayback({ pauseOnly: true });
    openExternal(url.toString());
  }

  togglePlayback({ pauseOnly = false } = {}) {
    if (!this.player.guestAlive()) return;
    this.player.guest.executeJavaScript(pauseOnly ? PAUSE_JS : TOGGLE_PLAY_JS, true).catch(() => {});
  }

  /** Opens a YouTube link (or bare video id) from the clipboard. Returns success. */
  openFromClipboard() {
    const url = normalizeUserUrl(clipboard.readText());
    if (!url) {
      const win = this.player.win;
      const opts = {
        type: 'info',
        title: C.APP_NAME,
        message: 'No YouTube link found on the clipboard.',
        detail: 'Copy a YouTube video link (or an 11-character video ID) and try again.',
        buttons: ['OK'],
      };
      if (win && !win.isDestroyed()) dialog.showMessageBox(win, opts);
      else dialog.showMessageBox(opts);
      return false;
    }
    this.player.loadUrl(url);
    this.player.show();
    return true;
  }

  async clearBrowsingData() {
    const win = this.player.win;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: C.APP_NAME,
      message: 'Sign out and clear all YouTube data?',
      detail: 'This removes your login, cookies, cache and site settings stored by FloatTube.',
      buttons: ['Clear data', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    const ses = session.fromPartition(C.PARTITION);
    await Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]);
    this.player.store.set('lastUrl', null);
    this.player.goHome();
  }

  // --- Sign in with an external browser (guaranteed sign-in path) ----------

  /** The installed browser used for sign-in, or null. */
  get signInBrowser() {
    if (this._signInBrowser === undefined) this._signInBrowser = findBrowser();
    return this._signInBrowser;
  }

  /** Called when Google rejects sign-in inside the player. */
  async offerBrowserSignIn() {
    if (this.signInRunning || Date.now() - this.lastRejectOffer < 30_000) return;
    this.lastRejectOffer = Date.now();
    const browser = this.signInBrowser;
    this.player.goHome();
    if (!browser) return;
    const { response } = await dialog.showMessageBox(this.player.win, {
      type: 'info',
      title: C.APP_NAME,
      message: 'Google blocked sign-in inside the player',
      detail:
        'Google sometimes refuses sign-in from browsers built into apps.\n\n' +
        `Sign in with ${browser.name} instead. It opens a private window where you sign in as usual, ` +
        'and FloatTube then picks up your YouTube sign-in automatically.',
      buttons: [`Sign in with ${browser.name}`, 'Not now'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) this.signInWithBrowser();
  }

  async signInWithBrowser() {
    if (this.signInRunning) return;
    const browser = this.signInBrowser;
    if (!browser) {
      dialog.showMessageBox(this.player.win, {
        type: 'warning',
        title: C.APP_NAME,
        message: 'No supported browser found',
        detail: 'Install Microsoft Edge, Google Chrome or Brave to sign in this way.',
        buttons: ['OK'],
      });
      return;
    }

    this.signInRunning = true;
    const player = this.player;
    const run = new AbortController();
    const status = new AbortController();
    // Don't let the always-on-top player cover the browser window.
    if (player.isAlive()) player.win.setAlwaysOnTop(false);

    // Non-modal status box; its only button cancels. Closed automatically when done.
    dialog
      .showMessageBox({
        type: 'info',
        title: C.APP_NAME,
        message: `Sign in using ${browser.name}`,
        detail:
          `A private ${browser.name} window has opened on Google's sign-in page.\n\n` +
          'Sign in there as usual. FloatTube will pick up your YouTube sign-in automatically ' +
          'and close that window.\n\n' +
          `Your password stays in ${browser.name}. FloatTube only copies the Google/YouTube login cookies, ` +
          'and the temporary browser profile is deleted afterwards.',
        buttons: ['Cancel sign-in'],
        noLink: true,
        signal: status.signal,
      })
      .then(() => {
        if (!status.signal.aborted) run.abort();
      })
      .catch(() => {});

    try {
      await signInWithBrowser({ browser, signal: run.signal });
      status.abort();
      player.goHome();
      player.show();
    } catch (err) {
      status.abort();
      if (!(err instanceof SignInCancelled)) {
        dialog.showMessageBox(player.win, {
          type: 'error',
          title: C.APP_NAME,
          message: 'Sign-in did not complete',
          detail: String(err?.message || err),
          buttons: ['OK'],
        });
      }
    } finally {
      this.signInRunning = false;
      if (player.isAlive() && player.store.get('alwaysOnTop')) player.win.setAlwaysOnTop(true, 'floating');
    }
  }

  showAbout() {
    const win = this.player.win;
    dialog
      .showMessageBox(win, {
        type: 'info',
        title: `About ${C.APP_NAME}`,
        message: `${C.APP_NAME} ${app.getVersion()}`,
        detail:
          'A frameless, always-on-top mini YouTube player.\n\n' +
          `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}\n\n` +
          'Not affiliated with YouTube or Google.',
        buttons: ['OK', 'Open project page'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        if (response === 1) openExternal(C.REPO_URL);
      });
  }

  // --- Launch at startup (only meaningful for packaged builds) ---------------

  /** Path Windows should launch: the real portable .exe, not its temp extraction. */
  get launchPath() {
    return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  }

  get canLaunchAtStartup() {
    return app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin');
  }

  get launchAtStartup() {
    if (!this.canLaunchAtStartup) return false;
    return app.getLoginItemSettings({ path: this.launchPath }).openAtLogin;
  }

  setLaunchAtStartup(on) {
    if (!this.canLaunchAtStartup) return;
    app.setLoginItemSettings({ openAtLogin: !!on, path: this.launchPath });
  }
}

module.exports = { Actions };
