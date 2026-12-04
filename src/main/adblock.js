'use strict';

/**
 * Network-level ad & tracker blocking for the YouTube session, powered by
 * Ghostery's open-source engine (@ghostery/adblocker-electron) with the
 * prebuilt EasyList + uBlock Origin ad/tracking lists.
 *
 * In-page YouTube ad handling (stripping video ads from player data, skipping,
 * hiding ad slots) lives in src/preload/youtube-preload.js.
 *
 * The compiled engine is cached in userData and refreshed every few days, so
 * startup is instant after the first run and still works offline.
 */

const fs = require('fs');
const path = require('path');
const { app, session } = require('electron');
const { PARTITION } = require('./constants');

const CACHE_FILE = () => path.join(app.getPath('userData'), 'adblock-engine.bin');
const CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const LOAD_TIMEOUT_MS = 6000;

class AdBlock {
  constructor() {
    /** @type {import('@ghostery/adblocker-electron').ElectronBlocker | null} */
    this.blocker = null;
    this.loading = null;
  }

  /** Loads the engine (from cache or network). Never throws. */
  load() {
    if (!this.loading) this.loading = this.loadEngine();
    return this.loading;
  }

  async loadEngine() {
    try {
      const { ElectronBlocker } = require('@ghostery/adblocker-electron');
      const file = CACHE_FILE();

      // Refresh stale lists — but keep the old cache as an offline fallback.
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(file).mtimeMs > CACHE_MAX_AGE_MS;
      } catch {
        /* no cache yet */
      }

      const fromNetwork = async () => {
        const blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, blocker.serialize());
        return blocker;
      };
      const fromCache = async () => ElectronBlocker.deserialize(new Uint8Array(await fs.promises.readFile(file)));

      if (stale) {
        try {
          this.blocker = await fromNetwork();
        } catch {
          this.blocker = await fromCache();
        }
      } else {
        try {
          this.blocker = await fromCache();
        } catch {
          this.blocker = await fromNetwork();
        }
      }
    } catch (err) {
      console.error('[adblock] Could not load filter lists:', err?.message || err);
      this.blocker = null;
    }
    if (this.blocker) {
      // Network blocking only. Ghostery's in-page scriptlet injection re-runs its
      // scripts repeatedly in Electron (nesting JSON.parse wrappers until the page
      // overflows its stack and playback breaks). YouTube's in-page ad handling is
      // done once, before page scripts, by src/preload/youtube-preload.js instead.
      this.blocker.config.loadCosmeticFilters = false;
    }
    return this.blocker;
  }

  /** Waits for the engine, but never longer than LOAD_TIMEOUT_MS (first run on a slow network). */
  async ready() {
    await Promise.race([this.load(), new Promise((r) => setTimeout(r, LOAD_TIMEOUT_MS))]);
  }

  /** Turns blocking on/off for the YouTube session. Returns whether it is now active. */
  async setEnabled(on) {
    const ses = session.fromPartition(PARTITION);
    const blocker = this.blocker || (on ? await this.load() : null);
    if (!blocker) return false;
    const active = blocker.isBlockingEnabled(ses);
    if (on && !active) blocker.enableBlockingInSession(ses);
    if (!on && active) blocker.disableBlockingInSession(ses);
    return blocker.isBlockingEnabled(ses);
  }
}

module.exports = { AdBlock };
