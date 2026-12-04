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
const { isInAppUrl, isSafeExternalUrl, unwrapRedirect } = require('./url-policy');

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

/**
 * Google blocks sign-in from embedded Chromium ("This browser or app may not
 * be secure"). It detects this from the User-Agent *and* Client Hints
 * (Sec-CH-UA headers / navigator.userAgentData), which reveal a Chromium build
 * without the "Google Chrome" brand. Presenting a consistent Firefox identity
 * (Firefox sends no Client Hints) is the proven fix used by Electron YouTube
 * clients; YouTube itself fully supports Firefox.
 */
function buildUserAgent() {
  const v = firefoxVersion();
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10.15'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`;
}

/** Strip Chromium-only Client Hint headers so requests match the Firefox UA. */
function stripClientHints(ses, userAgent) {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    for (const name of Object.keys(headers)) {
      if (/^sec-ch-ua/i.test(name)) delete headers[name];
    }
    headers['User-Agent'] = userAgent;
    callback({ requestHeaders: headers });
  });
}

function openExternal(url) {
  const target = unwrapRedirect(url);
  if (isSafeExternalUrl(target)) {
    shell.openExternal(target).catch((err) => console.error('[shell] openExternal failed:', err));
  }
}

/** Must be called before `app.whenReady()`. */
function applyEarlyHardening() {
  app.userAgentFallback = buildUserAgent();
}

/** Must be called after `app.whenReady()`. */
function configureSessions() {
  const ua = buildUserAgent();
  const yt = session.fromPartition(PARTITION);
  yt.setUserAgent(ua);
  stripClientHints(yt, ua);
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
