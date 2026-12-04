'use strict';

/**
 * Preload for the YouTube <webview> (sandboxed, context-isolated, no Node).
 *
 * FloatTube presents a Firefox identity so Google sign-in isn't rejected as an
 * "embedded browser" (see security.js). The User-Agent header alone isn't
 * enough: the page could still see Chromium-only APIs that real Firefox
 * doesn't have, and that mismatch makes Google reject the sign-in at random.
 *
 * This runs in the page's main world *before any page script* and only
 * removes those APIs. Nothing is faked or patched, so the environment looks
 * like real Firefox and nothing about it can be detected as tampering.
 *
 * It also disables passkeys (WebAuthn), so sign-in always uses a password.
 *
 * It exposes nothing to the page and talks to nothing.
 */

const { contextBridge } = require('electron');

contextBridge.executeInMainWorld({
  func: () => {
    try {
      // User-Agent Client Hints (navigator.userAgentData): Chromium-only.
      if ('userAgentData' in Navigator.prototype) delete Navigator.prototype.userAgentData;
    } catch {
      /* ignore */
    }
    try {
      // No passkeys / Windows Hello: without the WebAuthn API, Google never offers
      // "Use your passkey" and always signs in with email + password instead.
      if ('PublicKeyCredential' in window) delete window.PublicKeyCredential;
      if ('credentials' in Navigator.prototype) delete Navigator.prototype.credentials;
    } catch {
      /* ignore */
    }
    try {
      // window.chrome: Chromium-only. Removed on Google sign-in pages only;
      // YouTube itself doesn't need it.
      if (/(^|\.)google\.[a-z.]+$/i.test(location.hostname) && 'chrome' in window) delete window.chrome;
    } catch {
      /* ignore */
    }
  },
});
