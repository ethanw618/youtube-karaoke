import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickResult } from '../src/lyrics/pick.js';
import { searchLrclib, getLrclib } from '../src/lyrics/lrclib.js';

const track = (id, duration, synced = true) =>
  ({ id, trackName: `t${id}`, artistName: 'a', duration, syncedLyrics: synced ? '[00:01.00]x' : null });

test('ignores results without syncedLyrics', () => {
  const r = pickResult([track(1, 260, false), track(2, 200)], 260);
  assert.equal(r.result.id, 2);
});

test('prefers video 0–90s longer than the track', () => {
  const r = pickResult([track(1, 262), track(2, 250)], 260);
  assert.equal(r.result.id, 2);
  assert.equal(r.mayNotMatch, false);
});

test('closest when none in window', () => {
  const r = pickResult([track(1, 200), track(2, 290)], 400);
  assert.equal(r.result.id, 2);
  assert.equal(r.mayNotMatch, true);
});

test('video shorter than every track → closest, may not match', () => {
  const r = pickResult([track(1, 300), track(2, 280)], 250);
  assert.equal(r.result.id, 2);
  assert.equal(r.mayNotMatch, true);
});

test('no synced results', () => {
  assert.deepEqual(pickResult([track(1, 200, false)], 200), { result: null, mayNotMatch: false });
  assert.deepEqual(pickResult([], 200), { result: null, mayNotMatch: false });
});

function fakeFetch(body, ok = true, status = 200) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return { ok, status, json: async () => body }; };
  return { fn, calls };
}

test('searchLrclib builds the URL and header', async () => {
  const { fn, calls } = fakeFetch([track(1, 100)]);
  const res = await searchLrclib('陳奕迅 富士山下', fn);
  assert.equal(res.length, 1);
  assert.equal(calls[0].url, 'https://lrclib.net/api/search?q=' + encodeURIComponent('陳奕迅 富士山下'));
  assert.equal(calls[0].init.headers['Lrclib-Client'], 'karaoke-overlay-prototype/0.1');
});

test('getLrclib fetches by id and throws on HTTP errors', async () => {
  const ok = fakeFetch(track(7, 100));
  assert.equal((await getLrclib(7, ok.fn)).id, 7);
  assert.equal(ok.calls[0].url, 'https://lrclib.net/api/get/7');
  const bad = fakeFetch(null, false, 404);
  await assert.rejects(getLrclib(8, bad.fn), /lrclib 404/);
});

test('prefers word-timed lyrics when durations are about equally good', () => {
  const plain = { ...track(1, 250), hasWordSync: false };
  const worded = { ...track(2, 249), hasWordSync: true };
  assert.equal(pickResult([plain, worded], 251).result.id, 2);
});

test('does not trade a much better duration for word timing', () => {
  const plain = { ...track(1, 250), hasWordSync: false };
  const worded = { ...track(2, 230), hasWordSync: true };
  assert.equal(pickResult([plain, worded], 251).result.id, 1);
});
