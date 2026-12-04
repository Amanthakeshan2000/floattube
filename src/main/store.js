'use strict';

/**
 * Tiny, dependency-free persistent settings store.
 *
 * - Validates every value on load, so a corrupted or hand-edited file can
 *   never crash the app or put it into a broken state.
 * - Debounced, atomic writes (write temp file → rename) so a crash mid-write
 *   cannot corrupt settings.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { OPACITY_MIN, OPACITY_MAX, ZOOM_MIN, ZOOM_MAX } = require('./constants');

const DEFAULTS = Object.freeze({
  bounds: null, // { x, y, width, height } | null
  alwaysOnTop: true,
  opacity: 1,
  opaqueOnHover: true,
  autoHideToolbar: false,
  aspectLock: false,
  restoreLastPage: false,
  lastUrl: null,
  zoomFactor: 1,
  fullscreenMode: 'window', // 'window' = video fills the player window, 'screen' = whole monitor
  adBlock: true,
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool = (v) => typeof v === 'boolean';
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const VALIDATORS = {
  bounds: (v) =>
    v === null ||
    (v && typeof v === 'object' && ['x', 'y', 'width', 'height'].every((k) => isNum(v[k])) && v.width > 0 && v.height > 0),
  alwaysOnTop: isBool,
  opacity: (v) => isNum(v),
  opaqueOnHover: isBool,
  autoHideToolbar: isBool,
  aspectLock: isBool,
  restoreLastPage: isBool,
  lastUrl: (v) => v === null || (typeof v === 'string' && v.length < 4096),
  zoomFactor: (v) => isNum(v),
  fullscreenMode: (v) => v === 'window' || v === 'screen',
  adBlock: isBool,
};

const NORMALIZERS = {
  opacity: (v) => clamp(v, OPACITY_MIN, OPACITY_MAX),
  zoomFactor: (v) => clamp(Math.round(v * 100) / 100, ZOOM_MIN, ZOOM_MAX),
  bounds: (v) => (v ? { x: Math.round(v.x), y: Math.round(v.y), width: Math.round(v.width), height: Math.round(v.height) } : null),
};

class Store {
  constructor(fileName = 'settings.json') {
    this.file = path.join(app.getPath('userData'), fileName);
    this.data = { ...DEFAULTS };
    this.saveTimer = null;
    this.load();
  }

  load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return; // first run or unreadable file → defaults
    }
    if (!raw || typeof raw !== 'object') return;
    for (const key of Object.keys(DEFAULTS)) {
      if (key in raw && VALIDATORS[key](raw[key])) {
        this.data[key] = NORMALIZERS[key] ? NORMALIZERS[key](raw[key]) : raw[key];
      }
    }
  }

  get(key) {
    return this.data[key];
  }

  /** Returns a shallow copy of all settings. */
  all() {
    return { ...this.data };
  }

  /** Sets a value. Returns true if the stored value changed. */
  set(key, value) {
    if (!(key in DEFAULTS)) throw new Error(`Unknown setting: ${key}`);
    if (!VALIDATORS[key](value)) return false;
    const next = NORMALIZERS[key] ? NORMALIZERS[key](value) : value;
    if (JSON.stringify(this.data[key]) === JSON.stringify(next)) return false;
    this.data[key] = next;
    this.scheduleSave();
    return true;
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 400);
  }

  /** Writes to disk immediately (called on quit). */
  flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] Failed to save settings:', err);
    }
  }
}

module.exports = { Store, DEFAULTS };
