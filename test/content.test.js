import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAdShowing, getVideoId, isWatchUrl } from '../src/content/youtube.js';
import { fitFontSize } from '../src/content/overlay.js';

const fakePlayer = (...classes) => ({ classList: { contains: (c) => classes.includes(c) } });

test('isAdShowing reads ad-showing class', () => {
  assert.equal(isAdShowing(fakePlayer('ad-showing', 'playing-mode')), true);
  assert.equal(isAdShowing(fakePlayer('playing-mode')), false);
  assert.equal(isAdShowing(null), false);
});

test('getVideoId', () => {
  assert.equal(getVideoId('https://www.youtube.com/watch?v=abc&t=10'), 'abc');
  assert.equal(getVideoId('https://www.youtube.com/'), null);
  assert.equal(getVideoId('https://www.youtube.com/results?search_query=x'), null);
});

test('isWatchUrl true only for /watch', () => {
  assert.equal(isWatchUrl('https://www.youtube.com/watch?v=abc'), true);
  assert.equal(isWatchUrl('https://www.youtube.com/shorts/abc'), false);
  assert.equal(isWatchUrl('https://www.youtube.com/'), false);
});

test('fitFontSize', () => {
  assert.equal(fitFontSize(300, 500, 40), 40);
  assert.equal(fitFontSize(1000, 500, 40), 20);
  assert.equal(fitFontSize(10000, 500, 40), 14);
  assert.equal(fitFontSize(10000, 500, 40, 10), 10);
});

import { lyricTime } from '../src/content/timing.js';

test('lyricTime subtracts auto and manual offsets', () => {
  assert.equal(lyricTime(100, 12.5, 0.5), 87);
});

test('lyricTime with null autoOffset uses 0', () => {
  assert.equal(lyricTime(100, null, -0.5), 100.5);
});

import { hiddenPlayerUrl, isSameVideo } from '../src/content/youtube.js';

test('hidden copy is a watch page (YouTube refuses embeds inside youtube.com: error 152)', () => {
  assert.equal(hiddenPlayerUrl('abc_12', 42.7), 'https://www.youtube.com/watch?v=abc_12&t=42s');
  assert.equal(hiddenPlayerUrl('a b', 0), 'https://www.youtube.com/watch?v=a%20b&t=0s');
});

test('isSameVideo notices the hidden page moving on to another video', () => {
  assert.equal(isSameVideo('https://www.youtube.com/watch?v=abc&t=42s', 'abc'), true);
  assert.equal(isSameVideo('https://www.youtube.com/watch?v=xyz', 'abc'), false);
  assert.equal(isSameVideo('about:blank', 'abc'), false);
});
