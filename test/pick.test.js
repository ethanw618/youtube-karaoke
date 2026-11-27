import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickResult, nameInTitle } from '../src/lyrics/pick.js';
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

test("a song the video's title names beats one closer to the video's length (an album named after it)", () => {
  // made-up: the album "Hey!" holds "Hey!" (189 s) and "Other Song" (210 s); the video is 214 s
  const named = (id, trackName, duration) => ({ ...track(id, duration), trackName });
  const results = [named(1, 'Other Song (Remix)', 210), named(2, 'Hey!', 189), named(3, 'Hey! (Japanese Ver.)', 190)];
  // "Hey!" itself, not its Japanese version, though that's a second closer
  assert.equal(pickResult(results, 214, { title: "Some Group 그룹 'Hey!' MV" }).result.id, 2);
  assert.equal(pickResult(results, 214).result.id, 1); // without the title: by length, as before
  // the longest name the title holds wins ("Love Poem" over "Love")
  const love = [named(4, 'Love', 200), named(5, 'Love Poem', 250)];
  assert.equal(pickResult(love, 210, { title: 'Singer - Love Poem (Official MV)' }).result.id, 5);
  // a title naming none of them: by length, as before
  assert.equal(pickResult(results, 214, { title: 'Something else entirely' }).result.id, 1);
});

test('a song name is found in a title as whole words, brackets aside', () => {
  assert.ok(nameInTitle('Hey!', "Some Group 'Hey!' MV") > 0);
  assert.ok(nameInTitle('Hey (feat. Someone)', 'Group - HEY [MV]') > 0);
  assert.equal(nameInTitle('He', 'Group - Hey [MV]'), 0); // part of a word
  assert.equal(nameInTitle('Other Song', "Some Group 'Hey!' MV"), 0);
  assert.equal(nameInTitle('(Intro)', 'anything'), 0);
});

test("among songs the title names: the artist it names, then lyrics in its script, then the length", () => {
  // made-up results for a Korean MV titled "그룹 Group 'Shine' MV (KOR Ver.)", 240 s
  const t = (id, trackName, artistName, duration, lyrics) => ({ id, trackName, artistName, duration, syncedLyrics: lyrics });
  const ko = '[00:01.00]반짝이는 밤하늘 아래 우리 함께 노래해', en = '[00:01.00]Under the shining sky we sing', ja = '[00:01.00]かがやくよぞらのしたでうたおう';
  const title = "그룹 Group 'Shine' MV (KOR Ver.)";
  const results = [
    t(1, 'Shine', 'Someone Else', 239, en), // another artist's song of that name, closest in length
    t(2, 'Shine (Japanese Ver.)', '그룹 (Group)', 236, ja),
    t(3, 'Shine', 'Group', 231, en), // the English version, under the same name
    t(4, 'Shine', '그룹 (Group)', 230, ko),
  ];
  assert.equal(pickResult(results, 240, { title }).result.id, 4);
  // a video a rounding shorter than the song still fits (and fits better than none)
  assert.deepEqual(pickResult([t(5, 'Shine', 'Group', 320, ko), t(6, 'Shine', 'Group', 227, ko)], 319.96, { title }),
    { result: { id: 5, trackName: 'Shine', artistName: 'Group', duration: 320, syncedLyrics: ko }, mayNotMatch: false });
});

test("a title that's just the song's name doesn't name an act called that; a length a rounding off is exact", () => {
  // Unforgettable (made-up results like the real ones): the video is 191.98 s
  const t = (id, artistName, duration) => ({ id, trackName: 'Forever Yours', artistName, duration, syncedLyrics: '[00:01.00]x' });
  const results = [t(1, 'Forever Yours', 234), t(2, 'Country Singer', 184), t(3, 'Crooner', 192)];
  assert.equal(pickResult(results, 191.98, { title: 'Forever Yours' }).result.id, 3);
  // named apart from the song, the artist still counts
  assert.equal(pickResult(results, 191.98, { title: 'Forever Yours - Forever Yours (Live)' }).result.id, 1);
});
