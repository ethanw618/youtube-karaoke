import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSyncReport } from '../src/content/sync-report.js';
import { AutoSync } from '../src/lyrics/autosync.js';

test('sync report carries what auto-sync saw, compactly', () => {
  const lines = [{ start: 10.123456, end: 13.5, text: 'a' }, { start: 14, end: 16.25, text: 'b' }];
  const sync = new AutoSync(lines);
  sync.add([{ t: 1.23456, v: 0.123456 }, { t: 1.3, v: 0.5 }]);
  const r = buildSyncReport({
    video: { id: 'abc', title: 'T', duration: 200.5 },
    track: { id: 7, artistName: 'A', trackName: 'S', duration: 190 },
    source: 'lyricsfile', lines, sync, estimate: sync.estimate(),
    autoOffset: 3.2, savedAutoOffset: 1.1, manualOffset: -0.5, latencySeconds: 9.8,
  });
  assert.equal(r.v, 1);
  assert.deepEqual(r.lines, [[10.12, 13.5], [14, 16.25]]);
  assert.deepEqual(r.frames, [[1.2, 0.123], [1.3, 0.5]]);
  assert.equal(r.autoOffset, 3.2);
  assert.equal(r.savedAutoOffset, 1.1);
  assert.equal(r.track.duration, 190);
  assert.equal(r.estimate.state, 'listening');
  const json = JSON.stringify(r);
  assert.ok(json.length < 1000);
});

test('frames are capped to the latest 6 minutes', () => {
  const sync = new AutoSync([{ start: 1, end: 2 }]);
  sync.add(Array.from({ length: 4000 }, (_, i) => ({ t: i / 10, v: 0.1 })));
  const r = buildSyncReport({ lines: [], sync, estimate: sync.estimate() });
  assert.equal(r.frames.length, 3600);
  assert.equal(r.frames[0][0], 40);
});

test('sync report includes transcription anchors and transcripts (text truncated)', () => {
  const sync = new AutoSync([{ start: 1, end: 2 }]);
  sync.addAnchor({ d: 10 });
  sync.addAnchor({ d: 10.4 });
  const long = 'x'.repeat(200);
  const r = buildSyncReport({ lines: [], sync, estimate: sync.estimate(), transcripts: [{ t: 31.2, text: long, match: [3, 4] }] });
  assert.deepEqual(r.anchors, [10, 10.4]);
  assert.equal(r.region, 10.2);
  assert.equal(r.transcripts[0].text.length, 80);
  assert.deepEqual(r.transcripts[0].match, [3, 4]);
});

test('sync report carries a timeline of the timing in use (latest 10 minutes)', () => {
  const history = Array.from({ length: 400 }, (_, i) => ({
    t: i * 2 + 0.123, shift: 21.04, lag: 9.8312, rate: 1.02, state: 'locked', region: 20.98, underruns: 1,
  }));
  const r = buildSyncReport({ lines: [], sync: null, estimate: null, history });
  assert.equal(r.historyFields, 't,shift,lag,rate,state,region,underruns');
  assert.equal(r.history.length, 300);
  assert.deepEqual(r.history[0], [200.1, 21.04, 9.83, 1.02, 'L', 20.98, 1]);
});

test('sync report carries the lines timed from the singing', () => {
  const live = { timed: new Map([[3, { start: 41.234, end: 44.567, logp: -0.8123 }], [1, { start: 30, end: 33, logp: -1 }]]), lastRun: { at: 50, d: 21, stats: [] } };
  const r = buildSyncReport({ lines: [], sync: null, estimate: null, live });
  assert.deepEqual(r.aiTimed, [[1, 30, 33, -1], [3, 41.23, 44.57, -0.81]]);
  assert.equal(r.aiLastRun.d, 21);
});

test('sync report includes the syllable timing shown for lines timed from the singing', () => {
  const shown = [
    { start: 1, end: 2, text: 'a', timed: false },
    { start: 3.123, end: 4.5, text: 'bc', timed: true, words: [{ start: 3.123, end: 3.8, from: 0, to: 1 }, { start: 4, end: 4.5, from: 1, to: 2 }] },
  ];
  const r = buildSyncReport({ lines: [], shown, at: 3.46 });
  assert.deepEqual(r.aiShown, [[1, 3.12, 4.5, [3.12, 3.8, 4, 4.5]]]);
  assert.equal(r.at, 3.5);
});

test("sync report shows each duet line's pitch and the voice it was given", () => {
  const lines = [{ start: 1, end: 2, text: 'a', singer: 'low' }, { start: 2, end: 3, text: 'b' }];
  const r = buildSyncReport({ lines, sync: null, estimate: null, voices: [151.4, null] });
  assert.deepEqual(r.voices, [[0, 151, 'low', null, null, null, null, null, null], [1, null, null, null, null, null, null, null, null]]);
  const r2 = buildSyncReport({ lines, sync: null, estimate: null, voices: [{ f0: 231.4, dip: 0.0139, pitched: 0.89, tone: 2.7, lift: 0.912, shr: -6.234, print: -0.52 }, null] });
  assert.deepEqual(r2.voices[0], [0, 231, 'low', 0.014, 0.89, 2.7, 0.91, -6.23, -0.52]);
  assert.equal(buildSyncReport({ lines, sync: null, estimate: null }).voices, null);
});
