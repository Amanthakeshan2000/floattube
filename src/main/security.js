'use strict';

/**
 * Session configuration and app-wide web-contents hardening.
 *
 * Threat model: the only remote content is YouTube/Google inside a sandboxed
 * <webview>. It must never gain Node access, never navigate the host UI,
 * never open unmanaged windows, and only receive the permissions it needs.
 */

const { app, session, shell } = require('electron');
const { PARTITION } = require('./constants');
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
 * A plain Chrome user agent. Google refuses sign-in for user agents that
 * advertise "Electron", so we present the bundled Chromium honestly but
 * without the Electron/app tokens.
 */
function buildUserAgent() {
  const major = process.versions.chrome.split('.')[0];
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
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
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.backgroundThrottling = false; // keep playback smooth when covered/unfocused
    });
  });
}

module.exports = { applyEarlyHardening, configureSessions, installContentsGuards, openExternal };
