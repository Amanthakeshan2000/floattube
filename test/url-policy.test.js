'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isInAppUrl,
  isYouTubeUrl,
  isSignInUrl,
  isSafeExternalUrl,
  unwrapRedirect,
  normalizeUserUrl,
  getVideoId,
  buildShareUrl,
} = require('../src/main/url-policy');

test('isSignInUrl matches only Google sign-in pages, never YouTube', () => {
  assert.equal(isSignInUrl('https://accounts.google.com/ServiceLogin?service=youtube'), true);
  assert.equal(isSignInUrl('https://accounts.google.co.uk/signin'), true);
  for (const no of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://accounts.youtube.com/accounts/SetSID',
    'https://www.google.com/',
    'https://accounts.google.com.evil.example/x/',
    'http://accounts.google.com/',
    'nonsense',
  ]) {
    assert.equal(isSignInUrl(no), false, no);
  }
});

test('isInAppUrl allows YouTube and Google sign-in over https only', () => {
  for (const ok of [
    'https://www.youtube.com/',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://music.youtube.com/',
    'https://accounts.google.com/ServiceLogin',
    'https://accounts.youtube.com/accounts/SetSID',
    'https://www.google.co.uk/accounts/SetSID',
    'https://www.google.com.au/',
    'https://www.google.lk/',
  ]) {
    assert.equal(isInAppUrl(ok), true, ok);
  }
  for (const bad of [
    'http://www.youtube.com/',
    'https://evil.com/?youtube.com',
    'https://youtube.com.evil.com/',
    'https://notyoutube.com/',
    'https://google.evil.com/',
    'javascript:alert(1)',
    'file:///C:/Windows',
    '',
    'not a url',
  ]) {
    assert.equal(isInAppUrl(bad), false, bad);
  }
});

test('isYouTubeUrl excludes Google domains', () => {
  assert.equal(isYouTubeUrl('https://www.youtube.com/watch?v=x'), true);
  assert.equal(isYouTubeUrl('https://accounts.google.com/'), false);
});

test('isSafeExternalUrl only permits http(s)', () => {
  assert.equal(isSafeExternalUrl('https://example.com'), true);
  assert.equal(isSafeExternalUrl('http://example.com'), true);
  assert.equal(isSafeExternalUrl('file:///etc/passwd'), false);
  assert.equal(isSafeExternalUrl('ms-settings:'), false);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
});

test('unwrapRedirect extracts the real target of youtube.com/redirect links', () => {
  const wrapped = 'https://www.youtube.com/redirect?event=video_description&q=https%3A%2F%2Fexample.com%2Fpage';
  assert.equal(unwrapRedirect(wrapped), 'https://example.com/page');
  assert.equal(unwrapRedirect('https://www.youtube.com/redirect?q=file%3A%2F%2F%2Fx'), 'https://www.youtube.com/redirect?q=file%3A%2F%2F%2Fx');
  assert.equal(unwrapRedirect('https://example.com/'), 'https://example.com/');
});

test('normalizeUserUrl accepts ids and loose YouTube links', () => {
  assert.equal(normalizeUserUrl('dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(normalizeUserUrl('  youtu.be/dQw4w9WgXcQ '), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(normalizeUserUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(normalizeUserUrl('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(normalizeUserUrl(''), null);
  assert.equal(normalizeUserUrl('.'), null);
  assert.equal(normalizeUserUrl(undefined), null);
});

test('getVideoId handles every common URL shape', () => {
  const id = 'dQw4w9WgXcQ';
  assert.equal(getVideoId(`https://www.youtube.com/watch?v=${id}&t=42`), id);
  assert.equal(getVideoId(`https://youtu.be/${id}?t=10`), id);
  assert.equal(getVideoId(`https://www.youtube.com/shorts/${id}`), id);
  assert.equal(getVideoId(`https://www.youtube.com/live/${id}`), id);
  assert.equal(getVideoId(`https://www.youtube.com/embed/${id}`), id);
  assert.equal(getVideoId('https://www.youtube.com/'), null);
  assert.equal(getVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(getVideoId(`https://example.com/watch?v=${id}`), null);
});

test('buildShareUrl appends a whole-second timestamp only when > 0', () => {
  assert.equal(buildShareUrl('dQw4w9WgXcQ'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(buildShareUrl('dQw4w9WgXcQ', 0.9), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(buildShareUrl('dQw4w9WgXcQ', 75.6), 'https://youtu.be/dQw4w9WgXcQ?t=75');
});
