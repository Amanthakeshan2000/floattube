'use strict';

/**
 * Session configuration and app-wide web-contents hardening.
 *
 * Threat model: the only remote content is YouTube/Google inside a sandboxed
 * <webview>. It must never gain Node access, never navigate the host UI,
 * never open unmanaged windows, and only receive the permissions it needs.
 */

const { app, session, shell } = require('electron');
const { PARTITION, GUEST_PRELOAD_PATH } = require('./constants');
const { isInAppUrl, isSignInUrl, isSafeExternalUrl, unwrapRedirect } = require('./url-policy');

const ALLOWED_PERMISSIONS = new Set([
  'fullscreen', // YouTube's fullscreen button
  'clipboard-sanitized-write', // "Copy link" in the share dialog
  'mediaKeySystem', // encrypted media where available
  'keyboardLock', // Esc handling while fullscreen
  'storage-access', // Google sign-in cookie flows
  'top-level-storage-access',
]);

/**
 * Current-ish Firefox major version, derived from the date so the user agent
 * never goes stale (Firefox ships every 4 weeks; 134 shipped 2025-01-07).
 * One version is subtracted to stay safely behind the real release train.
 */
function firefoxVersion(now = Date.now()) {
  const FX134 = Date.UTC(2025, 0, 7);
  const FOUR_WEEKS = 28 * 24 * 60 * 60 * 1000;
  return 134 + Math.max(0, Math.floor((now - FX134) / FOUR_WEEKS) - 1);
}

const PLATFORM =
  process.platform === 'win32'
    ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : 'X11; Linux x86_64';

/**
 * Identity for YouTube and everything else: the real engine (Chromium), without
 * the Electron and app tokens.
 *
 * Never present Firefox to YouTube. Its player stops after about 40 seconds with
 * "Something went wrong. Refresh or try again later." when the User-Agent does
 * not match the engine that is actually running.
 */
const CHROMIUM_UA = `Mozilla/5.0 (${PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

/**
 * Identity for Google's sign-in pages only. Google blocks sign-in from embedded
 * Chromium ("This browser or app may not be secure"), detected from the
 * User-Agent and Client Hints. Firefox sends no Client Hints, so they are
 * stripped to match.
 */
const FIREFOX_UA = `Mozilla/5.0 (${PLATFORM.replace('10_15_7', '10.15')}; rv:${firefoxVersion()}.0) Gecko/20100101 Firefox/${firefoxVersion()}.0`;

const userAgentFor = (url) => (isSignInUrl(url) ? FIREFOX_UA : CHROMIUM_UA);

/** Makes request headers match the identity of the page that sends them. */
function applyIdentityHeaders(ses) {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    const wc = details.webContents;
    const pageUa = wc && !wc.isDestroyed() ? wc.getUserAgent() : CHROMIUM_UA;
    const ua = details.resourceType === 'mainFrame' ? userAgentFor(details.url) : pageUa;
    for (const name of Object.keys(headers)) {
      if (/^user-agent$/i.test(name) || (ua === FIREFOX_UA && /^sec-ch-ua/i.test(name))) delete headers[name];
    }
    headers['User-Agent'] = ua;
    callback({ requestHeaders: headers });
  });
}

/** Switches a guest's identity (navigator.userAgent) as it enters and leaves Google sign-in. */
function followIdentity(contents) {
  const update = (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    const ua = userAgentFor(details.url);
    if (contents.getUserAgent() !== ua) contents.setUserAgent(ua);
  };
  contents.on('did-start-navigation', update);
  contents.on('did-redirect-navigation', update);
}

function openExternal(url) {
  const target = unwrapRedirect(url);
  if (isSafeExternalUrl(target)) {
    shell.openExternal(target).catch((err) => console.error('[shell] openExternal failed:', err));
  }
}

/** Must be called before `app.whenReady()`. */
function applyEarlyHardening() {
  app.userAgentFallback = CHROMIUM_UA;
}

/** Must be called after `app.whenReady()`. */
function configureSessions() {
  const yt = session.fromPartition(PARTITION);
  yt.setUserAgent(CHROMIUM_UA);
  applyIdentityHeaders(yt);
  yt.setSpellCheckerEnabled(false);

  const originOf = (wc, url) => url || (wc && !wc.isDestroyed() ? wc.getURL() : '');

  yt.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && isInAppUrl(originOf(wc, details?.requestingUrl)));
  });
  yt.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    return ALLOWED_PERMISSIONS.has(permission) && isInAppUrl(originOf(wc, requestingOrigin));
  });

  // The host UI session never needs any permission.
  session.defaultSession.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/**
 * Installs global guards on every WebContents ever created.
 * @param {{ getHostContents: () => Electron.WebContents | null,
 *           openInPlayer: (url: string) => void }} hooks
 */
function installContentsGuards(hooks) {
  app.on('web-contents-created', (_event, contents) => {
    // No unmanaged popups — ever. YouTube links stay in the player, the rest go to the browser.
    contents.setWindowOpenHandler(({ url }) => {
      if (isInAppUrl(url)) hooks.openInPlayer(url);
      else openExternal(url);
      return { action: 'deny' };
    });

    if (contents.getType() === 'webview') {
      followIdentity(contents);
      contents.on('will-navigate', (event, url) => {
        if (!isInAppUrl(url)) {
          event.preventDefault();
          openExternal(url);
        }
      });
      return;
    }

    // Host UI: a local file that must never navigate anywhere.
    contents.on('will-navigate', (event) => event.preventDefault());

    // Lock down any <webview> the host tries to create.
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      const host = hooks.getHostContents();
      if (!host || contents !== host || params.partition !== PARTITION || !isInAppUrl(params.src)) {
        event.preventDefault();
        return;
      }
      // Only our own vetted guest preload — never anything the page or host asked for.
      webPreferences.preload = GUEST_PRELOAD_PATH;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.backgroundThrottling = false; // keep playback smooth when covered/unfocused
      // The guest's own prefs decide whether its fullscreen request resizes the window.
      // Never resize: video fills the player window; "screen" mode is applied by PlayerWindow.
      webPreferences.disableHtmlFullscreenWindowResize = true;
    });
  });
}

module.exports = { applyEarlyHardening, configureSessions, installContentsGuards, openExternal };
