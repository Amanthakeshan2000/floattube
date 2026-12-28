'use strict';

/**
 * End-to-end smoke test: boots the real app (isolated profile), waits for
 * YouTube to load, drives the UI through the preload bridge, checks the
 * results in the main process, saves a capture of the window and exits.
 *
 *   npm run smoke          → exit code 0 on success
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = process.env.SMOKE_OUT || path.join(os.tmpdir(), 'floattube-smoke');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
app.setPath('userData', path.join(OUT, 'userData'));
process.env.FLOATTUBE_SMOKE = '1';

require('../../src/main/main.js');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => {
  console.error('SMOKE TIMEOUT');
  app.exit(2);
}, 120_000);

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('did-attach-webview', (_ev, guest) => {
    guest.setAudioMuted(true);
    guest.once('did-stop-loading', () => run(win, guest).catch((err) => {
      console.error(err);
      app.exit(1);
    }));
  });
});

async function run(win, guest) {
  await wait(3000);
  const host = win.webContents;
  const js = (code) => host.executeJavaScript(code, true);

  check('window is frameless & visible', win.isVisible() && !win.isFullScreen());
  check('always on top by default', win.isAlwaysOnTop());
  check('YouTube loaded in guest', /youtube\.com/.test(guest.getURL()), guest.getURL());
  check('user agent has no Electron token', !/Electron|floattube/i.test(guest.getUserAgent()), guest.getUserAgent());

  check('YouTube sees the real engine, not Firefox', /Chrome\//.test(guest.getUserAgent()) && !/Firefox/.test(guest.getUserAgent()));

  // A fresh profile may bounce through Google's passive sign-in check first.
  for (let i = 0; i < 30 && guest.isLoading(); i++) await wait(500);
  await wait(500);

  const ui = JSON.parse(
    await js(`JSON.stringify({
      cls: document.getElementById('app').className,
      title: document.getElementById('title').textContent,
      pin: document.getElementById('btn-pin').getAttribute('aria-pressed'),
      hasNode: typeof require !== 'undefined' || typeof process !== 'undefined',
    })`),
  );
  check('toolbar rendered state', ui.pin === 'true' && !ui.cls.includes('is-loading'), JSON.stringify(ui));
  check('renderer has no Node access', ui.hasNode === false);

  const guestHasNode = await guest.executeJavaScript('typeof require !== "undefined" || typeof process !== "undefined"');
  check('guest has no Node access', guestHasNode === false);

  // Responsive: the YouTube viewport must track the window at every size.
  const startBounds = win.getBounds();
  for (const [w, h] of [[480, 302], [960, 572], [340, 276], [700, 900]]) {
    win.setBounds({ ...startBounds, width: w, height: h });
    await wait(900);
    const cb = win.getContentBounds();
    const [gw, gh] = await guest.executeJavaScript('[innerWidth, innerHeight]');
    const overflow = await js('document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight');
    check(
      `page fills window at ${w}x${h}`,
      gw === cb.width - 2 && gh === cb.height - 2 - 32 && !overflow,
      `youtube ${gw}x${gh}, window ${cb.width}x${cb.height}`,
    );
  }
  win.setBounds(startBounds);
  await wait(500);

  // Opacity via the bridge
  await js(`window.floattube.command('set-opacity', 0.6)`);
  await wait(300);
  check('opacity applied', Math.abs(win.getOpacity() - 0.6) < 0.02, String(win.getOpacity()));
  await js(`window.floattube.command('set-opacity', 5)`); // out of range → clamped
  await wait(300);
  check('opacity clamped to max', Math.abs(win.getOpacity() - 1) < 0.02, String(win.getOpacity()));

  // Pin toggle
  await js(`window.floattube.command('toggle-pin')`);
  await wait(300);
  const pinnedOff = !win.isAlwaysOnTop();
  const pinUi = await js(`document.getElementById('btn-pin').getAttribute('aria-pressed')`);
  await js(`window.floattube.command('toggle-pin')`);
  await wait(300);
  check('pin toggles off and back on', pinnedOff && pinUi === 'false' && win.isAlwaysOnTop());

  // Unknown commands are ignored by the preload whitelist
  await js(`window.floattube.command('__proto__'); window.floattube.command('constructor')`);
  check('unknown commands ignored', !win.isDestroyed());

  // Navigation: load a page, go back
  const before = guest.getURL();
  guest.loadURL('https://www.youtube.com/feed/trending');
  await new Promise((r) => guest.once('did-stop-loading', r));
  await wait(800);
  const backEnabled = await js(`!document.getElementById('btn-back').disabled`);
  check('back button enables after navigation', backEnabled === true);
  await js(`window.floattube.command('back')`);
  await new Promise((r) => guest.once('did-stop-loading', r));
  check('back navigates', guest.getURL() === before, guest.getURL());

  // Popup to an external site is denied (no new windows)
  const { BrowserWindow } = require('electron');
  const countBefore = BrowserWindow.getAllWindows().length;
  // Note: would normally call shell.openExternal; use an in-app URL so nothing opens on the desktop.
  await guest.executeJavaScript(`window.open('https://www.youtube.com/feed/subscriptions', '_blank')`, true);
  await wait(1500);
  check('popups never create windows', BrowserWindow.getAllWindows().length === countBefore);
  check('in-app popup loads in player', /feed\/subscriptions|accounts\.google/.test(guest.getURL()), guest.getURL());

  // Video playback works with the browser identity we present.
  guest.loadURL('https://www.youtube.com/watch?v=jNQXAC9IVRw');
  let playback = null;
  for (let i = 0; i < 30; i++) {
    await wait(500);
    playback = await guest
      .executeJavaScript(`(() => { const v = document.querySelector('video'); return v ? { t: v.currentTime, rs: v.readyState } : null; })()`)
      .catch(() => null);
    if (playback && playback.t > 1) break;
  }
  check('video plays', !!playback && playback.t > 1, JSON.stringify(playback));

  // Fullscreen button: default fills the player window; "screen" mode fills the monitor.
  const { player: p } = global.__floattube;
  const clickFullscreen = () => guest.executeJavaScript(`document.querySelector('.ytp-fullscreen-button').click()`, true);
  const pressEsc = () => {
    guest.focus();
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  };
  const fsBounds = win.getBounds();
  await clickFullscreen();
  await wait(1500);
  let gv = await guest.executeJavaScript('[innerWidth, innerHeight]');
  let cb = win.getContentBounds();
  check(
    'fullscreen fills the player window (not the monitor)',
    p.htmlFullscreen && !win.isFullScreen() && win.getBounds().width === fsBounds.width && gv[0] === cb.width && gv[1] === cb.height,
    `youtube ${gv.join('x')}, window ${cb.width}x${cb.height}`,
  );
  win.setBounds({ ...fsBounds, width: 800, height: 482 });
  await wait(1200);
  gv = await guest.executeJavaScript('[innerWidth, innerHeight]');
  check('window fullscreen follows resizing', gv[0] === 800 && gv[1] === 482, gv.join('x'));
  pressEsc();
  await wait(1500);
  check('Esc exits fullscreen', !p.htmlFullscreen && !win.isFullScreen());
  win.setBounds(fsBounds);
  await wait(600);

  p.setFullscreenMode('screen');
  await clickFullscreen();
  await wait(2000);
  const disp = require('electron').screen.getDisplayMatching(fsBounds).bounds;
  gv = await guest.executeJavaScript('[innerWidth, innerHeight]');
  check('screen mode fills the monitor', win.isFullScreen() && gv[0] === disp.width && gv[1] === disp.height, gv.join('x'));
  await clickFullscreen();
  await wait(2000);
  const back = win.getBounds();
  check(
    'leaving screen mode restores the window',
    !win.isFullScreen() && !p.htmlFullscreen && back.width === fsBounds.width && back.height === fsBounds.height,
    JSON.stringify(back),
  );
  p.setFullscreenMode('window');

  guest.loadURL('https://www.youtube.com/');
  await new Promise((r) => guest.once('did-stop-loading', r));

  // Capture (docked toolbar)
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'window.png'), img.toPNG());

  // --- Behaviours driven through the main-process API ---
  const { player } = global.__floattube;

  const widthBefore = win.getBounds().width;
  player.setAspectLock(true);
  await wait(300);
  let b = win.getContentBounds();
  let videoRatio = (b.width - 2) / (b.height - 2 - 32);
  check(
    '16:9 lock snaps video area (docked toolbar)',
    b.width === widthBefore && Math.abs(videoRatio - 16 / 9) < 0.01,
    `${b.width}x${b.height}`,
  );

  player.setAutoHideToolbar(true);
  await wait(400);
  b = win.getContentBounds();
  videoRatio = (b.width - 2) / (b.height - 2);
  check(
    '16:9 lock re-snaps when toolbar auto-hides',
    // grows if needed so the window never goes below the minimum height
    b.width >= widthBefore && b.height >= 276 && Math.abs(videoRatio - 16 / 9) < 0.01,
    `${b.width}x${b.height}`,
  );
  const revealedAtFirst = await js(`document.getElementById('app').classList.contains('revealed')`);
  check('auto-hide shows toolbar briefly on enable', revealedAtFirst === true);
  // The toolbar stays docked while a page loads (YouTube's player needs it), then hides.
  player.dockToolbar();
  await wait(200);
  check('toolbar stays docked while a page loads', !(await js(`document.getElementById('app').classList.contains('autohide')`)));
  player.undockToolbarSoon();
  for (let i = 0; i < 40 && player.toolbarDocked; i++) await wait(500);
  await wait(2800); // cursor is not over the window in CI-like runs
  const autoState = await js(`({ cls: document.getElementById('app').className,
      region: getComputedStyle(document.getElementById('toolbar')).webkitAppRegion,
      vis: getComputedStyle(document.getElementById('toolbar')).visibility })`);
  const cursorInside = (() => {
    const p = require('electron').screen.getCursorScreenPoint();
    const wb = win.getBounds();
    return p.x >= wb.x && p.x < wb.x + wb.width && p.y >= wb.y && p.y < wb.y + wb.height;
  })();
  check(
    'auto-hidden toolbar is invisible and not a drag region',
    cursorInside || (autoState.cls.includes('autohide') && !autoState.cls.includes('revealed') && autoState.region === 'no-drag' && autoState.vis === 'hidden'),
    JSON.stringify(autoState),
  );
  const img2 = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'window-autohide.png'), img2.toPNG());

  player.setAutoHideToolbar(false);
  player.setAspectLock(false);

  player.setZoom(1.2);
  await wait(200);
  check('zoom applies to guest', Math.abs(guest.getZoomFactor() - 1.2) < 0.01, String(guest.getZoomFactor()));
  player.setZoom(9);
  check('zoom is clamped', player.store.get('zoomFactor') === 2);
  player.setZoom(1);

  player.moveToCorner('top-left');
  await wait(200);
  const wa = require('electron').screen.getDisplayMatching(win.getBounds()).workArea;
  b = win.getBounds();
  check('move to corner', b.x === wa.x + 24 && b.y === wa.y + 24, JSON.stringify(b));
  player.resetBounds();
  await wait(300);
  b = win.getBounds();
  check('reset restores default size', b.width === 480 && b.height === 302, JSON.stringify(b));

  // Settings persisted
  app.emit('before-quit');
  const settings = JSON.parse(fs.readFileSync(path.join(OUT, 'userData', 'settings.json'), 'utf8'));
  check('settings persisted', settings.alwaysOnTop === true && settings.opacity === 1 && !!settings.bounds, JSON.stringify(settings.bounds));

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed. Capture: ${path.join(OUT, 'window.png')}`);
  app.exit(failed ? 1 : 0);
}
