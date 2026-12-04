'use strict';

/**
 * "Sign in with Microsoft Edge": a guaranteed sign-in path.
 *
 * Google blocks sign-in from browsers embedded in apps, and that check is
 * risk-based, so no in-app identity passes it 100% of the time. A real,
 * installed browser always passes. So when needed, we:
 *
 *   1. Launch Edge (or Chrome / Brave) with a fresh, private, temporary profile,
 *      opened straight on Google's YouTube sign-in page.
 *   2. The user signs in there normally. We never see or touch the password.
 *      The browser's debugging port is used *only* at browser level to read
 *      cookies; no page is ever controlled or scripted.
 *   3. Once YouTube's login cookies appear, we copy only the Google / YouTube
 *      cookies into the player's session, close the browser and delete the
 *      temporary profile.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, session } = require('electron');
const { PARTITION } = require('./constants');

const SIGNIN_URL =
  'https://accounts.google.com/ServiceLogin?service=youtube&passive=false&continue=' +
  encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&next=%2F');

const COOKIE_DOMAIN = /(^|\.)(youtube\.com|google\.(com|[a-z]{2,3})(\.[a-z]{2})?)$/i;
const POLL_MS = 1500;
const TIMEOUT_MS = 15 * 60 * 1000;

/** Installed Chromium-based browsers Google accepts, in order of preference. */
function findBrowser() {
  const env = process.env;
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates =
    process.platform === 'win32'
      ? [
          ['Microsoft Edge', path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
          ['Microsoft Edge', path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
          ['Google Chrome', path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe')],
          ['Google Chrome', path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')],
          ['Google Chrome', path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')],
          ['Brave', path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
          ['Brave', path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
        ]
      : process.platform === 'darwin'
        ? [
            ['Microsoft Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
            ['Google Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
            ['Brave', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
          ]
        : [
            ['Google Chrome', '/usr/bin/google-chrome'],
            ['Microsoft Edge', '/usr/bin/microsoft-edge'],
            ['Chromium', '/usr/bin/chromium'],
          ];
  for (const [name, exe] of candidates) {
    try {
      if (fs.statSync(exe).isFile()) return { name, exe };
    } catch {
      /* not installed here */
    }
  }
  return null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class SignInCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled.');
    this.name = 'SignInCancelled';
  }
}

/** Minimal Chrome DevTools Protocol client over the browser-level WebSocket. */
class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      } catch {
        return;
      }
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    });
    const failAll = () => {
      for (const p of this.pending.values()) p.reject(new Error('Browser connection closed'));
      this.pending.clear();
    };
    this.ws.addEventListener('close', failAll);
    this.ws.addEventListener('error', failAll);
  }

  open() {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', () => reject(new Error('Could not connect to the browser')), { once: true });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/** True once the browser holds a signed-in YouTube session. */
function isSignedIn(cookies) {
  const yt = cookies.filter((c) => /(^|\.)youtube\.com$/i.test(c.domain));
  return yt.some((c) => c.name === 'LOGIN_INFO') && yt.some((c) => /^(__Secure-3PSID|SID)$/.test(c.name));
}

/** Copies Google/YouTube cookies (CDP format) into an Electron session. Returns the count imported. */
async function importCookies(cookies, ses) {
  let count = 0;
  for (const c of cookies) {
    if (!COOKIE_DOMAIN.test(c.domain) || c.partitionKey) continue;
    const host = c.domain.replace(/^\./, '');
    const details = {
      url: `https://${host}${c.path || '/'}`,
      name: c.name,
      value: c.value,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite:
        c.sameSite === 'Strict' ? 'strict' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'None' ? 'no_restriction' : 'unspecified',
    };
    // Leading dot = domain cookie; otherwise host-only (required for __Host- cookies).
    if (c.domain.startsWith('.')) details.domain = c.domain;
    if (!c.session && c.expires > 0) details.expirationDate = c.expires;
    try {
      await ses.cookies.set(details);
      count++;
    } catch (err) {
      console.warn(`[signin] Skipped cookie ${c.name} on ${c.domain}: ${err.message}`);
    }
  }
  await ses.cookies.flushStore();
  return count;
}

async function removeDir(dir) {
  // The browser may hold file locks for a moment after exiting.
  for (let i = 0; i < 10; i++) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await wait(500);
    }
  }
}

/**
 * Runs the whole external sign-in. Resolves with the number of imported
 * cookies; rejects with SignInCancelled if the user closes the browser or
 * `signal` aborts.
 * @param {{ browser: { name: string, exe: string }, signal?: AbortSignal, url?: string,
 *           onProgress?: (stage: 'launching' | 'waiting' | 'importing') => void }} opts
 */
async function signInWithBrowser({ browser, signal, url = SIGNIN_URL, onProgress = () => {} }) {
  const profileDir = path.join(app.getPath('temp'), `floattube-signin-${crypto.randomBytes(6).toString('hex')}`);
  await fs.promises.mkdir(profileDir, { recursive: true });

  onProgress('launching');
  const child = spawn(
    browser.exe,
    [
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0', // random free port, written to DevToolsActivePort
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      // Keep the Google session cookies portable (not bound to this temporary profile).
      '--disable-features=DeviceBoundSessions,EnableBoundSessionCredentials',
      '--new-window',
      url,
    ],
    { stdio: 'ignore', windowsHide: false },
  );

  let exited = false;
  child.on('exit', () => (exited = true));
  child.on('error', () => (exited = true));

  let cdp = null;
  const cleanup = async () => {
    if (cdp) {
      await Promise.race([cdp.send('Browser.close').catch(() => {}), wait(1500)]);
      cdp.close();
    }
    if (!exited) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    await wait(500);
    await removeDir(profileDir);
  };

  try {
    // 1. Find the debugging port.
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    let port = null;
    for (let i = 0; i < 80 && !port; i++) {
      if (signal?.aborted || exited) throw new SignInCancelled();
      try {
        port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]) || null;
      } catch {
        await wait(250);
      }
    }
    if (!port) throw new Error(`${browser.name} did not start.`);

    // 2. Connect at browser level (no page is ever attached or scripted).
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    cdp = new CdpClient(version.webSocketDebuggerUrl);
    await cdp.open();
    onProgress('waiting');

    // 3. Wait for the user to finish signing in.
    const deadline = Date.now() + TIMEOUT_MS;
    let cookies = [];
    for (;;) {
      if (signal?.aborted || exited) throw new SignInCancelled();
      if (Date.now() > deadline) throw new Error('Sign-in timed out.');
      try {
        cookies = (await cdp.send('Storage.getCookies')).cookies || [];
      } catch {
        if (exited) throw new SignInCancelled();
      }
      if (isSignedIn(cookies)) break;
      await wait(POLL_MS);
    }
    // Let the final redirects settle, then take the complete set.
    await wait(2500);
    cookies = (await cdp.send('Storage.getCookies').catch(() => ({ cookies }))).cookies || cookies;

    // 4. Import into the player's session.
    onProgress('importing');
    return await importCookies(cookies, session.fromPartition(PARTITION));
  } finally {
    await cleanup();
  }
}

module.exports = { findBrowser, signInWithBrowser, importCookies, isSignedIn, SignInCancelled, SIGNIN_URL };
