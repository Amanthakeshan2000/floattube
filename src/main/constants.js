'use strict';

const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

module.exports = Object.freeze({
  APP_ID: 'com.opensource.floattube',
  APP_NAME: 'FloatTube',

  HOME_URL: 'https://www.youtube.com/',
  PARTITION: 'persist:youtube',

  /** Height of the custom toolbar in CSS px — must match --toolbar-h in styles.css. */
  TOOLBAR_HEIGHT: 32,

  DEFAULT_SIZE: { width: 480, height: 302 }, // 16:9 video (480×270) + toolbar
  // YouTube's player never shrinks below 320×240; keep the window big enough
  // that the video is never clipped (240 + toolbar + border, 320 + scrollbar room).
  MIN_SIZE: { width: 340, height: 276 },
  SCREEN_MARGIN: 24,

  OPACITY_MIN: 0.3,
  OPACITY_MAX: 1,

  ZOOM_MIN: 0.5,
  ZOOM_MAX: 2,
  ZOOM_STEP: 0.1,

  ASPECT_RATIO: 16 / 9,

  TOGGLE_SHORTCUT: 'CommandOrControl+Shift+Y',

  ICON_PATH: path.join(ROOT, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
  RENDERER_HTML: path.join(ROOT, 'src', 'renderer', 'index.html'),
  PRELOAD_PATH: path.join(ROOT, 'src', 'preload', 'preload.js'),
  GUEST_PRELOAD_PATH: path.join(ROOT, 'src', 'preload', 'youtube-preload.js'),

  REPO_URL: 'https://github.com/Amanthakeshan2000/floattube',
});
