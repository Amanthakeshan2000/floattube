'use strict';

/**
 * Decides which URLs may load inside the player and which are handed to the
 * user's default browser. Keeping this in one place makes the security model
 * easy to audit.
 */

const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;
// Google sign-in hops through accounts.google.com and country domains such as
// google.co.uk / google.com.au / google.lk to set cookies — allow all of them.
const GOOGLE_HOST = /(^|\.)google\.(com|[a-z]{2,3})(\.[a-z]{2})?$/i;

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True for https URLs that belong in the player (YouTube + Google sign-in). */
function isInAppUrl(url) {
  const u = parse(url);
  if (!u || u.protocol !== 'https:') return false;
  return YOUTUBE_HOST.test(u.hostname) || GOOGLE_HOST.test(u.hostname);
}

/** True for YouTube pages specifically (used to decide what to remember / share). */
function isYouTubeUrl(url) {
  const u = parse(url);
  return !!u && u.protocol === 'https:' && YOUTUBE_HOST.test(u.hostname);
}

/** True for Google's sign-in pages, which need a different browser identity (see security.js). */
function isSignInUrl(url) {
  const u = parse(url);
  return !!u && u.protocol === 'https:' && /^accounts\.google\.(com|[a-z]{2,3})(\.[a-z]{2})?$/i.test(u.hostname);
}

/** Only plain web links may be passed to the OS shell. */
function isSafeExternalUrl(url) {
  const u = parse(url);
  return !!u && (u.protocol === 'https:' || u.protocol === 'http:');
}

/**
 * YouTube wraps outbound links as youtube.com/redirect?q=<target>.
 * Unwrap them so the browser opens the real destination directly.
 */
function unwrapRedirect(url) {
  const u = parse(url);
  if (u && YOUTUBE_HOST.test(u.hostname) && u.pathname === '/redirect') {
    const target = u.searchParams.get('q');
    if (target && isSafeExternalUrl(target)) return target;
  }
  return url;
}

/**
 * Accepts loose user input ("dQw4w9WgXcQ", "youtu.be/…", "youtube.com/watch?v=…")
 * and returns a loadable YouTube URL, or null.
 */
function normalizeUserUrl(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text) return null;
  if (/^[\w-]{11}$/.test(text)) return `https://www.youtube.com/watch?v=${text}`;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const u = parse(withScheme);
  if (!u || !YOUTUBE_HOST.test(u.hostname)) return null;
  u.protocol = 'https:';
  return u.toString();
}

/** Extracts the 11-char video id from watch / shorts / live / embed / youtu.be URLs. */
function getVideoId(url) {
  const u = parse(url);
  if (!u || !YOUTUBE_HOST.test(u.hostname)) return null;
  let id = null;
  if (/(^|\.)youtu\.be$/i.test(u.hostname)) id = u.pathname.slice(1).split('/')[0];
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else {
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})/);
    if (m) id = m[2];
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** Short shareable link, optionally starting at `seconds`. */
function buildShareUrl(videoId, seconds = 0) {
  const t = Math.floor(seconds);
  return `https://youtu.be/${videoId}${t > 0 ? `?t=${t}` : ''}`;
}

module.exports = {
  isInAppUrl,
  isYouTubeUrl,
  isSignInUrl,
  isSafeExternalUrl,
  unwrapRedirect,
  normalizeUserUrl,
  getVideoId,
  buildShareUrl,
};
