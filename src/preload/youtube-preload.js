'use strict';

/**
 * Preload for the YouTube <webview> (sandboxed, context-isolated, no Node).
 *
 * 1. Disables passkeys: without the WebAuthn API, Google never offers
 *    "Use your passkey" / Windows Hello and always signs in with a password.
 *
 * 2. Blocks video ads (when "Block ads" is on), in three layers:
 *    a. PREVENT: strip the ad schedule (adPlacements / playerAds / adSlots)
 *       from YouTube's player data, both from the initial page
 *       (ytInitialPlayerResponse) and from every later player/next API
 *       response (JSON.parse + Response.json), before the player reads it.
 *    b. SKIP: if an ad still plays (e.g. server-inserted), mute it, run it at
 *       16x, jump to its end and press Skip, then restore volume and speed.
 *    c. HIDE: banner, feed, sidebar and overlay ads, plus the
 *       "Ad blockers are not allowed" popup (playback is resumed).
 *
 * 3. Recovers from "Something went wrong": if that error interrupts a video
 *    that was playing, the page is reloaded at the same second.
 *
 * Layer (a) and the passkey change run in the page's main world before any
 * page script. They wrap natives with Proxies, so the functions still look
 * native. Layers (b) and (c) run in this isolated world and only touch the
 * DOM. Nothing is exposed to the page.
 */

const { contextBridge, ipcRenderer } = require('electron');

let config = { adBlock: true };
try {
  config = ipcRenderer.sendSync('ft:guest-config') || config;
} catch {
  /* keep defaults */
}

// ---------------------------------------------------------------------------
// Main world (before page scripts)
// ---------------------------------------------------------------------------

contextBridge.executeInMainWorld({
  args: [!!config.adBlock],
  func: (adBlock) => {
    // --- No passkeys -------------------------------------------------------
    try {
      if ('PublicKeyCredential' in window) delete window.PublicKeyCredential;
      if ('credentials' in Navigator.prototype) delete Navigator.prototype.credentials;
    } catch {
      /* ignore */
    }

    if (!adBlock || !/(^|\.)youtube\.com$/.test(location.hostname)) return;

    // --- (a) Strip ad data from player responses ----------------------------
    const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
    const NESTED = ['playerResponse', 'response'];

    const prune = (obj, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 3) return obj;
      if (Array.isArray(obj)) {
        for (const item of obj) prune(item, depth + 1);
        return obj;
      }
      for (const key of AD_KEYS) {
        if (key in obj) delete obj[key];
      }
      for (const key of NESTED) {
        if (obj[key] && typeof obj[key] === 'object') prune(obj[key], depth + 1);
      }
      return obj;
    };

    // Initial page data: `var ytInitialPlayerResponse = {...}` assigns through this setter.
    try {
      let initial;
      Object.defineProperty(window, 'ytInitialPlayerResponse', {
        configurable: true,
        enumerable: true,
        get: () => initial,
        set: (value) => {
          initial = prune(value);
        },
      });
    } catch {
      /* ignore */
    }

    // Every later response (watch-page navigations, autoplay, playlists).
    try {
      JSON.parse = new Proxy(JSON.parse, {
        apply(target, thisArg, args) {
          const result = Reflect.apply(target, thisArg, args);
          try {
            if (result && typeof result === 'object') prune(result);
          } catch {
            /* ignore */
          }
          return result;
        },
      });
    } catch {
      /* ignore */
    }

    try {
      const proto = Response.prototype;
      proto.json = new Proxy(proto.json, {
        apply(target, thisArg, args) {
          return Reflect.apply(target, thisArg, args).then((data) => {
            try {
              prune(data);
            } catch {
              /* ignore */
            }
            return data;
          });
        },
      });
    } catch {
      /* ignore */
    }
  },
});

// ---------------------------------------------------------------------------
// Isolated world: skip ads that still play, hide ad elements
// ---------------------------------------------------------------------------

if (config.adBlock && /(^|\.)youtube\.com$/.test(location.hostname)) {
  const AD_CSS = `
    #masthead-ad, ytd-banner-promo-renderer, ytd-statement-banner-renderer,
    ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-display-ad-renderer,
    ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer,
    ytd-compact-promoted-video-renderer, ytd-video-masthead-ad-v3-renderer,
    ytd-primetime-promo-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
    ytd-companion-slot-renderer, ytd-action-companion-ad-renderer,
    ytd-search-pyv-renderer, ytd-merch-shelf-renderer, #player-ads,
    ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
    ytd-rich-item-renderer:has(ytd-ad-slot-renderer),
    ytd-rich-section-renderer:has(ytd-statement-banner-renderer),
    .ytp-ad-overlay-container, .ytp-ad-text-overlay, .ytp-ad-image-overlay,
    .ytp-featured-product, .ytp-suggested-action,
    ytd-enforcement-message-view-model,
    tp-yt-paper-dialog:has(ytd-enforcement-message-view-model) {
      display: none !important;
    }`;

  const SKIP_BUTTONS =
    '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, ' +
    '.ytp-ad-skip-button-container button, button[id^="skip-button"]';

  let inAd = false;
  let saved = null;

  const tick = () => {
    const player = document.querySelector('#movie_player, .html5-video-player');
    const video = player && player.querySelector('video');

    if (player && video && player.classList.contains('ad-showing')) {
      if (!inAd) {
        inAd = true;
        saved = { muted: video.muted, rate: video.playbackRate };
      }
      video.muted = true;
      if (video.playbackRate !== 16) video.playbackRate = 16;
      // Jump to the end of short, separate ad videos (never on a long, stitched stream).
      if (Number.isFinite(video.duration) && video.duration > 0 && video.duration <= 120 && video.currentTime < video.duration - 0.3) {
        video.currentTime = video.duration - 0.1;
      }
      document.querySelectorAll(SKIP_BUTTONS).forEach((b) => b.click());
    } else if (inAd) {
      inAd = false;
      if (video && saved) {
        video.muted = saved.muted;
        video.playbackRate = saved.rate === 16 ? 1 : saved.rate;
      }
      saved = null;
    }

    // "Ad blockers are not allowed" enforcement popup → remove it and keep playing.
    const enforcement = document.querySelector('ytd-enforcement-message-view-model');
    if (enforcement) {
      enforcement.closest('tp-yt-paper-dialog')?.remove();
      enforcement.remove();
      document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((b) => b.remove());
      if (video && video.paused) video.play().catch(() => {});
    }
  };

  const start = () => {
    const style = document.createElement('style');
    style.id = 'floattube-adblock';
    style.textContent = AD_CSS;
    (document.head || document.documentElement).appendChild(style);
    setInterval(tick, 250);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

// ---------------------------------------------------------------------------
// Isolated world: resume a video that YouTube's player gave up on
// ---------------------------------------------------------------------------

if (/(^|\.)youtube\.com$/.test(location.hostname) && window === window.top) {
  const KEY = 'floattube-recoveries';
  const MAX_RECOVERIES = 2; // per WINDOW_MS, so a video that really is broken can't loop
  const WINDOW_MS = 10 * 60 * 1000;
  let playing = { id: null, time: 0 };

  setInterval(() => {
    const url = new URL(location.href);
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : null;
    const player = document.querySelector('#movie_player');
    const video = player && player.querySelector('video');
    if (!id || !video) return;
    if (playing.id !== id) playing = { id, time: 0 };

    const error = player.querySelector('.ytp-error');
    if (!error || !error.offsetParent) {
      if (!player.classList.contains('ad-showing') && video.currentTime > 0) playing.time = video.currentTime;
      return;
    }
    if (playing.time < 5) return; // never played: unavailable, private, region-locked…

    try {
      const now = Date.now();
      const recent = JSON.parse(sessionStorage.getItem(KEY) || '[]').filter((t) => now - t < WINDOW_MS);
      if (recent.length >= MAX_RECOVERIES) return;
      sessionStorage.setItem(KEY, JSON.stringify([...recent, now]));
    } catch {
      return; // can't count attempts → don't risk a reload loop
    }
    url.searchParams.set('t', `${Math.floor(playing.time)}s`);
    playing.time = 0;
    location.replace(url.href);
  }, 1000);
}
