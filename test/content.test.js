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

import { syncEstimate } from '../src/content/timing.js';

test("the AI's timed lines' shift wins over loudness", () => {
  const loud = { state: 'locked', offset: 22.2, confidence: 0.6 };
  assert.deepEqual(syncEstimate(loud, { aiOn: true, aiShift: -5.712, aiHeardSec: 40, aiTimed: 2 }), { state: 'locked', offset: -5.71, confidence: 0.6 });
});

test('loudness waits while the AI has heard little singing, then may place the song', () => {
  const loud = { state: 'locked', offset: 22.2 };
  assert.deepEqual(syncEstimate(loud, { aiOn: true, aiShift: null, aiHeardSec: 10, aiTimed: 0 }), { state: 'listening', offset: null });
  assert.deepEqual(syncEstimate(loud, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 0 }), loud);
  assert.deepEqual(syncEstimate(loud, { aiOn: false, aiShift: null, aiHeardSec: 0, aiTimed: 0 }), loud);
});

test("loudness's tentative guess doesn't move lyrics the AI has begun to time", () => {
  // 1st of tha Month: one line timed at −5.7, loudness (gapless lyrics) +22.2
  const guess = { state: 'tentative', offset: 22.2 };
  assert.deepEqual(syncEstimate(guess, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 1 }), { state: 'listening', offset: null });
  assert.deepEqual(syncEstimate(guess, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 0 }), guess);
});

test("a loudness lock far from the AI's timed line doesn't move the lyrics", () => {
  // made-up: the AI timed one line at −1.2, loudness locked 19 s away on an intro the lyrics leave out
  const far = { state: 'locked', offset: -20.2 };
  assert.deepEqual(syncEstimate(far, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 1, aiLastShift: -1.2 }), { state: 'listening', offset: null });
  // one that agrees with it does, at the AI line's exact shift; any lock before the AI times a line too
  const near = { state: 'locked', offset: -0.7 };
  assert.deepEqual(syncEstimate(near, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 1, aiLastShift: -1.2 }), { state: 'locked', offset: -1.2 });
  assert.deepEqual(syncEstimate(far, { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 0, aiLastShift: null }), far);
});

import { plausibleShifts } from '../src/content/timing.js';

test('shifts at which a video can hold the song: its extra length as intro, give or take 15 s', () => {
  assert.deepEqual(plausibleShifts(245, 244), { from: -15, to: 16 });
  assert.deepEqual(plausibleShifts(300, 240), { from: -15, to: 75 });
  assert.deepEqual(plausibleShifts(230, 240), { from: -15, to: 15 }); // a little shorter
  assert.equal(plausibleShifts(180, 240), null); // an edit: anything goes
  assert.equal(plausibleShifts(245, undefined), null);
  assert.equal(plausibleShifts(NaN, 240), null);
});

import { hiddenHost } from '../src/content/youtube.js';

test("the hidden look-ahead copies go in the page's body, not the player YouTube moves", () => {
  // theater mode and fullscreen move the player; an iframe moved in the page reloads
  const player = { id: 'movie_player' }, body = { id: 'body' };
  const saved = globalThis.document;
  globalThis.document = { body };
  try { assert.equal(hiddenHost(player), body); } finally { globalThis.document = saved; }
  assert.equal(hiddenHost(player), saved?.body ?? player);
});

test("a line the AI timed near loudness's shift gives the exact shift at once", () => {
  // Good-bye Baby (made-up numbers alike): loudness locked 2.8 s early on singing the lyrics leave out
  const ai = { aiOn: true, aiShift: null, aiHeardSec: 40, aiTimed: 1, aiLastShift: 89.62 };
  assert.deepEqual(syncEstimate({ state: 'locked', offset: 86.7 }, ai), { state: 'locked', offset: 89.62 });
  assert.deepEqual(syncEstimate({ state: 'tentative', offset: 87 }, ai), { state: 'locked', offset: 89.62 });
  // far apart, neither moves the lyrics (as before)
  assert.deepEqual(syncEstimate({ state: 'tentative', offset: 60 }, ai), { state: 'listening', offset: null });
});

test('a confident loudness lock shows the lyrics before the AI has timed a line', () => {
  const sure = { state: 'locked', offset: 0.46, confidence: 0.63 };
  assert.deepEqual(syncEstimate(sure, { aiOn: true, aiShift: null, aiHeardSec: 12, aiTimed: 0 }), sure);
  // a weaker one waits for the AI, as before
  const weak = { state: 'locked', offset: -20.8, confidence: 0.34 };
  assert.deepEqual(syncEstimate(weak, { aiOn: true, aiShift: null, aiHeardSec: 12, aiTimed: 0 }), { ...weak, state: 'listening', offset: null });
  // once the AI has timed a line, a lock waits for it again (its timed lines decide)
  assert.equal(syncEstimate(sure, { aiOn: true, aiShift: null, aiHeardSec: 12, aiTimed: 1, aiLastShift: 9 }).offset, null);
});
