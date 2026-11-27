import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutoSync } from '../src/lyrics/autosync.js';

function prng(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

/** 24 lines with irregular lengths and gaps (album time), and a 20 s break after line 12. */
function fixtureLines() {
  const r = prng(11);
  const lines = [];
  let t = 10;
  for (let i = 0; i < 24; i++) {
    const dur = 2 + r() * 3;
    lines.push({ start: t, end: t + dur, text: `line ${i}`, breakBefore: i === 0 || i === 12 });
    t += dur + (i === 11 ? 20 : 0.5 + r() * 1.8);
  }
  return lines;
}
const active = (lines, x) => lines.some((l) => x >= l.start && x < l.end);

/**
 * Feeds a synthetic vocal envelope (10 Hz) for video times [from, to) where singing follows the
 * lyrics shifted by d(t), in 1 s batches, calling estimate() after each. Returns all estimates.
 */
function feed(sync, lines, dFn, from, to, { flips = 0.1, seed = 3 } = {}) {
  const r = prng(seed);
  const results = [];
  for (let b = from; b < to; b += 1) {
    const frames = [];
    for (let k = 0; k < 10; k++) {
      const t = Math.round((b + k / 10) * 10) / 10;
      let sing = active(lines, t - dFn(t));
      if (r() < flips) sing = !sing;
      frames.push({ t, v: (sing ? 0.6 : 0.02) + (r() - 0.5) * 0.02 });
    }
    sync.add(frames);
    results.push({ t: b + 1, ...sync.estimate() });
  }
  return results;
}

test('recovers d = 12.4 within 0.2 s and locks within 60 s of singing', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const firstSung = lines[0].start + 12.4;
  const res = feed(sync, lines, () => 12.4, 0, firstSung + 60);
  const last = res[res.length - 1];
  assert.equal(last.state, 'locked');
  assert.ok(Math.abs(last.offset - 12.4) <= 0.2, `offset ${last.offset}`);
});

test('intro shift d = 25 locks correctly', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const res = feed(sync, lines, () => 25, 0, lines[0].start + 25 + 60);
  const last = res[res.length - 1];
  assert.equal(last.state, 'locked');
  assert.ok(Math.abs(last.offset - 25) <= 0.2, `offset ${last.offset}`);
});

test('follows a mid-song shift', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const d = (t) => (t < 90 ? 5 : 13);
  const res = feed(sync, lines, d, 0, 130);
  const at90 = res.find((x) => x.t === 90);
  assert.ok(Math.abs(at90.offset - 5) <= 0.2, `before shift ${at90.offset}`);
  const last = res[res.length - 1];
  assert.ok(Math.abs(last.offset - 13) <= 0.2, `after shift ${last.offset}`);
});

test('holds offset through a 20 s break', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const d = 7;
  const res = feed(sync, lines, () => d, 0, lines[12].start + d + 2);
  const breakFrom = lines[11].end + d, breakTo = lines[12].start + d;
  const during = res.filter((x) => x.t > breakFrom && x.t <= breakTo);
  assert.ok(during.length >= 15);
  for (const x of during) assert.ok(x.state === 'locked' && Math.abs(x.offset - d) <= 0.2, `at ${x.t}: ${x.state} ${x.offset}`);
});

test('noise only never locks', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const r = prng(99);
  for (let b = 0; b < 150; b++) {
    const frames = Array.from({ length: 10 }, (_, k) => ({ t: b + k / 10, v: r() < 0.3 ? 0.6 * r() : 0.02 * r() }));
    sync.add(frames);
    assert.notEqual(sync.estimate().state, 'locked', `locked at ${b}`);
  }
});

test('early onset gives a tentative offset', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  const res = feed(sync, lines, () => 8, 0, lines[0].start + 8 + 1.5, { flips: 0 });
  const last = res[res.length - 1];
  assert.equal(last.state, 'tentative');
  assert.ok(Math.abs(last.offset - 8) <= 0.3, `offset ${last.offset}`);
});

test('nothing heard yet → listening, offset null', () => {
  const sync = new AutoSync(fixtureLines());
  assert.deepEqual(sync.estimate(), { offset: null, state: 'listening', confidence: 0, heardSec: 0, region: null, anchors: 0 });
});

test('estimate() is fast enough to run every 2 s', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  feed(sync, lines, () => 12.4, 0, 120);
  const t0 = performance.now();
  sync.estimate();
  assert.ok(performance.now() - t0 < 20, `took ${performance.now() - t0} ms`);
});

test('no onset guess when listening started mid-song', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  // listening starts at video 95 s, in a quiet stretch before a sung line: an onset is heard,
  // but it is not the first line of the song, so no tentative guess
  const d = 6;
  const start = Math.floor(lines[12].start + d - 4);
  const res = feed(sync, lines, () => d, start, lines[12].start + d + 1.5, { flips: 0 });
  assert.notEqual(res[res.length - 1].state, 'tentative');
});

/** Song-like: dense lines (0.2–0.8 s gaps), reverb tails, backing vocals in the gaps, varying loudness. */
function songLike({ d, backing = 0.25, from = 0, seconds = 150 }) {
  const r0 = prng(4);
  const lines = [];
  let t = 15;
  for (let i = 0; i < 40; i++) {
    const dur = 2.5 + r0() * 3;
    lines.push({ start: t, end: t + dur, text: `l${i}`, breakBefore: i === 0 || i === 16 });
    t += dur + 0.2 + r0() * 0.6 + (i === 15 ? 18 : 0);
  }
  const r = prng(7);
  const sung = (x) => lines.some((l) => x >= l.start - 0.15 && x < l.end + 0.6);
  const sync = new AutoSync(lines);
  const res = [];
  for (let b = from; b < from + seconds; b++) {
    const frames = [];
    for (let k = 0; k < 10; k++) {
      const tt = b + k / 10;
      let s = sung(tt - d);
      if (!s && r() < backing) s = true;
      if (r() < 0.05) s = !s;
      frames.push({ t: tt, v: s ? 0.25 + r() * 0.5 : 0.02 });
    }
    sync.add(frames);
    res.push({ t: b + 1 - from, ...sync.estimate() });
  }
  return res;
}

test('locks on a song-like track with reverb tails and backing vocals', () => {
  const res = songLike({ d: 9.3 });
  const firstLock = res.find((x) => x.state === 'locked');
  assert.ok(firstLock && firstLock.t <= 60, `first lock ${firstLock?.t}`);
  const last = res[res.length - 1];
  assert.equal(last.state, 'locked');
  assert.ok(Math.abs(last.offset - 9.3) <= 0.3, `offset ${last.offset}`);
});

test('heavy backing vocals heard from mid-song: locks on the right section of the song', () => {
  const res = songLike({ d: 22, backing: 0.4, from: 70 });
  const last = res[res.length - 1];
  assert.equal(last.state, 'locked');
  // Known limitation: very heavy backing vocals plus reverb tails keep the vocal track sounding
  // past each line's end, which leans the match up to ~0.8 s late (the ±0.5 s buttons cover it).
  // What matters here is the right section: before the fix this locked at 31.8 s.
  assert.ok(Math.abs(last.offset - 22) <= 1, `offset ${last.offset}`);
});

test('reports how much of the song it has heard', () => {
  const sync = new AutoSync(fixtureLines());
  sync.add(Array.from({ length: 50 }, (_, i) => ({ t: i / 10, v: 0.02 })));
  assert.equal(sync.estimate().heardSec, 5);
});

import { readFileSync } from 'node:fs';

/** Real report from a music video (24 s intro skit; lyric timings and vocal loudness only). */
function replayReport(file) {
  const rep = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
  const sync = new AutoSync(rep.lines.map(([start, end]) => ({ start, end })));
  const out = [];
  for (let i = 0; i < rep.frames.length; i += 10) {
    sync.add(rep.frames.slice(i, i + 10).map(([t, v]) => ({ t, v })));
    out.push({ t: rep.frames[Math.min(i + 9, rep.frames.length - 1)][0], ...sync.estimate() });
  }
  return out;
}

test('real MV: faint separation hiss during the intro is not mistaken for singing', () => {
  const res = replayReport('report-gee-mv.json');
  for (const r of res.filter((x) => x.t < 23)) assert.equal(r.offset, null, `guess ${r.offset} at ${r.t}s`);
  const last = res[res.length - 1];
  // (Gee's lines run back to back too: a guess, not a lock; the transcription put it at ~21)
  assert.equal(last.state, 'tentative');
  assert.ok(last.offset >= 25.5 && last.offset <= 26.3, `offset ${last.offset}`);
});

test('lyrics with no break between lines: loudness only guesses, never locks', () => {
  // 1st of tha Month: every line runs into the next; the rap opens quietly, and loudness locked
  // +22 s late on the louder entry at 37 s (the AI timed a line at −5.7)
  const res = replayReport('report-1st-of-tha-month.json');
  for (const r of res) assert.notEqual(r.state, 'locked', `locked at ${r.offset} by ${r.t}s`);
  assert.equal(res.at(-1).state, 'tentative');
});

// ---- transcription anchors ----

/** Perfectly regular lines (3 s sung, 1 s gap): loudness alone can't tell 4 s shifts apart. */
function regularSong(d, seconds = 90) {
  const lines = Array.from({ length: 40 }, (_, i) => ({ start: 10 + i * 4, end: 13 + i * 4, text: `l${i}` }));
  const r = prng(5);
  const frames = [];
  for (let t = 0; t < seconds; t += 0.1) {
    const tt = Math.round(t * 10) / 10;
    let s = lines.some((l) => tt - d >= l.start && tt - d < l.end);
    if (r() < 0.05) s = !s;
    frames.push({ t: tt, v: s ? 0.4 : 0.02 });
  }
  return { lines, frames };
}

test('one anchor alone does not move the search', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  sync.addAnchor({ d: 50 });
  const res = feed(sync, lines, () => 12.4, 0, lines[0].start + 12.4 + 60);
  const last = res[res.length - 1];
  assert.equal(last.region, null);
  assert.equal(last.state, 'locked');
  assert.ok(Math.abs(last.offset - 12.4) <= 0.2, `offset ${last.offset}`);
});

test('two agreeing anchors restrict the lock to region ± 4 s', () => {
  const { lines, frames } = regularSong(12.4);
  const sync = new AutoSync(lines);
  sync.addAnchor({ d: 12.0 });
  sync.addAnchor({ d: 13.1 });
  let e;
  for (let i = 0; i < frames.length; i += 10) { sync.add(frames.slice(i, i + 10)); e = sync.estimate(); }
  assert.ok(Math.abs(e.region - 12.55) < 1e-9, `region ${e.region}`);
  assert.equal(e.state, 'locked');
  assert.ok(Math.abs(e.offset - 12.4) <= 0.3, `offset ${e.offset}`);
});

test('anchors disable the onset first guess (real MV report)', () => {
  const rep = JSON.parse(readFileSync(new URL('./fixtures/report-gee-mv.json', import.meta.url), 'utf8'));
  const sync = new AutoSync(rep.lines.map(([start, end]) => ({ start, end })));
  sync.addAnchor({ d: 25.4 });
  sync.addAnchor({ d: 26.4 });
  const seen = [];
  for (let i = 0; i < rep.frames.length; i += 10) {
    sync.add(rep.frames.slice(i, i + 10).map(([t, v]) => ({ t, v })));
    seen.push(sync.estimate());
  }
  for (const e of seen) assert.ok(e.offset === null || Math.abs(e.offset - 25.9) <= 0.6, `jumped to ${e.offset} (${e.state})`);
  assert.equal(seen[seen.length - 1].state, 'locked');
});

test('a new region far away replaces the old one', () => {
  const sync = new AutoSync(fixtureLines());
  sync.addAnchor({ d: 10 });
  sync.addAnchor({ d: 10.5 });
  assert.equal(sync.estimate().region, 10.25);
  sync.addAnchor({ d: 30 });
  assert.equal(sync.estimate().region, 10.25); // one far anchor isn't enough
  sync.addAnchor({ d: 30.6 });
  assert.equal(sync.estimate().region, 30.3);
});

test('a region a few seconds off still locks on the true shift, not its edge', () => {
  for (const bias of [4.5, 6]) {
    const lines = fixtureLines();
    const sync = new AutoSync(lines);
    sync.addAnchor({ d: 12.4 + bias - 0.2 });
    sync.addAnchor({ d: 12.4 + bias + 0.2 });
    const res = feed(sync, lines, () => 12.4, 0, lines[0].start + 12.4 + 70);
    const last = res[res.length - 1];
    assert.ok(Math.abs(last.offset - 12.4) <= 0.3, `bias ${bias}: ${last.state} ${last.offset}`);
  }
});

test('a region far off never produces a confident lock at its edge', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  sync.addAnchor({ d: 12.4 + 9.8 });
  sync.addAnchor({ d: 12.4 + 10.2 });
  const res = feed(sync, lines, () => 12.4, 0, lines[0].start + 12.4 + 70);
  for (const r of res) if (r.state === 'locked') assert.ok(Math.abs(r.offset - 12.4) <= 0.3, `locked at ${r.offset}`);
});

test('once locked, loudness can still follow an edit outside the region (no new anchors)', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  sync.addAnchor({ d: 5.2 });
  sync.addAnchor({ d: 4.8 });
  const res = feed(sync, lines, (t) => (t < 90 ? 5 : 13), 0, 150);
  const last = res[res.length - 1];
  assert.ok(Math.abs(last.offset - 13) <= 0.3, `after edit ${last.offset}`);
});

test('anchors outside the searchable range are ignored', () => {
  const sync = new AutoSync(fixtureLines());
  sync.addAnchor({ d: -45 });
  sync.addAnchor({ d: -44.5 });
  assert.equal(sync.estimate().region, null);
  assert.equal(sync.estimate().anchors, 0);
});

test('real MV with back-to-back lines: transcription anchors win over a flat loudness score', () => {
  // Gee: auto-sync locked at 25.9 (two lines late); the transcribed lines put it at ~21
  // (the third line was heard in the chunk 32.6–38.5 s).
  const rep = JSON.parse(readFileSync(new URL('./fixtures/report-gee-mv-3.json', import.meta.url), 'utf8'));
  const sync = new AutoSync(rep.lines.map(([start, end]) => ({ start, end })));
  const anchorsAt = [[38.5, 20.87], [56.1, 21.09]]; // [video time the match arrived, d]
  let e;
  for (let i = 0; i < rep.frames.length; i += 10) {
    const batch = rep.frames.slice(i, i + 10);
    sync.add(batch.map(([t, v]) => ({ t, v })));
    const now = batch[batch.length - 1][0];
    while (anchorsAt.length && anchorsAt[0][0] <= now) sync.addAnchor({ d: anchorsAt.shift()[1] });
    e = sync.estimate();
  }
  assert.equal(e.region, 20.98);
  assert.equal(e.state, 'locked');
  assert.ok(Math.abs(e.offset - 21) <= 0.5, `offset ${e.offset}`);
});

// ---- a sung intro the lyrics leave out ----

/**
 * Made-up rap heard through the look-ahead (16 s ahead, in 1 s batches): an intro the lyrics leave
 * out (2.6–20 s, choppy, with one denser stretch), one lyric line at 27 s, a pause with a short
 * ad-lib at 35 s, then lines back to back from 42.7 s. The lyrics are where they're sung (d ≈ 0).
 */
function rapWithIntro({ seconds = 100, anchorsAt = null } = {}) {
  const lines = [{ start: 27, end: 30.2 }];
  for (let t = 42.7; t < seconds + 20; t += 2.3) lines.push({ start: t, end: t + 2.3 });
  const r = prng(9);
  const sung = (t) => (t >= 2.6 && t < 20) || (t >= 35 && t < 35.6) ||
    lines.some((l) => t >= l.start + 0.3 && t < l.end - 0.1);
  const sync = new AutoSync(lines);
  const LAG = 16;
  const res = [];
  for (let b = 0; b < seconds + LAG; b++) {
    const frames = [];
    for (let k = 0; k < 10; k++) {
      const t = Math.round((b + k / 10) * 10) / 10;
      // rapped: a dip every third frame, except a denser 4.5 s in the intro and the ad-lib
      const dense = (t >= 6 && t < 10.5) || (t >= 35 && t < 35.6);
      const v = sung(t) && (dense || Math.round(t * 10) % 3 !== 2) ? 0.05 + r() * 0.12 : 0.002 + r() * 0.004;
      frames.push({ t, v });
    }
    sync.add(frames);
    if (anchorsAt !== null && b - LAG === anchorsAt) { sync.addAnchor({ d: -0.2 }); sync.addAnchor({ d: 0.4 }); }
    res.push({ t: b - LAG, ...sync.estimate() });
  }
  return res;
}

test('a sung intro the lyrics leave out is not taken for the first line (fast rap)', () => {
  // Not Like Us: loudness locked 20.8 s early on the intro, from its first 16 s (its first line
  // laid over a denser stretch of the intro), and showed lines 20 s ahead until the AI timed two
  // lines; without that, the ad-lib after the intro's pause gave an onset guess 8 s late.
  for (const r of rapWithIntro()) {
    assert.ok(r.offset === null || Math.abs(r.offset) <= 1, `${r.state} at ${r.offset} by ${r.t}s`);
  }
});

test('a sung intro the lyrics leave out: two anchors still lock it', () => {
  const res = rapWithIntro({ seconds: 60, anchorsAt: 30 });
  for (const r of res) assert.ok(r.offset === null || Math.abs(r.offset) <= 1, `${r.state} at ${r.offset} by ${r.t}s`);
  assert.equal(res.at(-1).state, 'locked');
});

test('after a jump back in the video, the lock holds on what is heard there', () => {
  const lines = fixtureLines();
  const sync = new AutoSync(lines);
  feed(sync, lines, () => 12.4, 0, lines[0].start + 12.4 + 90);
  assert.equal(sync.estimate().state, 'locked');
  const res = feed(sync, lines, () => 12.4, 20, 60); // jumped back to 20 s
  for (const r of res) assert.ok(r.state === 'locked' && Math.abs(r.offset - 12.4) <= 0.3, `${r.state} ${r.offset}`);
});
