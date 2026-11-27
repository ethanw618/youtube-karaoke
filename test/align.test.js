import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forcedAlign, logSoftmax } from '../src/lyrics/align/ctc-align.js';
import { romanizeLine, hangulSyllable } from '../src/lyrics/align/romanize.js';
import { LiveTiming, VOCAB } from '../src/lyrics/align/live.js';

const FRAME = 0.02;
const V = 31;

/**
 * Fake model output (quantized like the worker's: q = round(−logp × 10)) for singing that follows
 * `lines` shifted by d: each line's letters evenly over 80% of its length, blanks between.
 */
function fakeEmissions(lines, d, from, to, { sing = () => true, holdLast = null, weak = () => false, han = null } = {}) {
  const n = Math.round((to - from) / FRAME);
  const q = new Uint8Array(n * V);
  for (let i = 0; i < n; i++) { q.fill(120, i * V, (i + 1) * V); q[i * V] = 1; } // silence: blank
  lines.forEach((l, li) => {
    if (!sing(li)) return;
    const letters = romanizeLine(l.text, han ? { han } : {}).flatMap((u) => [...u.letters]);
    const a = l.start + d, b = l.start + d + (l.end - l.start) * 0.8;
    letters.forEach((ch, k) => {
      const t = a + ((b - a) * k) / letters.length;
      const i0 = Math.round((t - from) / FRAME);
      for (let i = i0; i < i0 + 2; i++) {
        if (i < 0 || i >= n) continue;
        q.fill(80, i * V, (i + 1) * V);
        q[i * V + VOCAB[ch]] = weak(li) ? 30 : 1; // weak: heard faintly (log-prob −3)
      }
    });
    // holdLast: { line, sec } keeps that line's last letter sounding for sec seconds more
    if (holdLast && holdLast.line === li) {
      const last = letters[letters.length - 1];
      const i0 = Math.round((b - from) / FRAME), i1 = Math.round((b + holdLast.sec - from) / FRAME);
      for (let i = i0; i < i1 && i < n; i++) { q.fill(80, i * V, (i + 1) * V); q[i * V + VOCAB[last]] = 1; }
    }
  });
  return { q, n };
}

/** Feeds emissions in 5.85 s chunks, as the worker does. */
function feed(live, lines, d, from, to, opts) {
  const { q, n } = fakeEmissions(lines, d, from, to, opts);
  const per = Math.round(5.85 / FRAME);
  for (let i = 0; i < n; i += per) {
    const T = Math.min(per, n - i);
    live.addEmissions({ t0: from + i * FRAME, frameSec: FRAME, T, V, data: q.subarray(i * V, (i + T) * V) });
  }
}

const LINES = [
  { start: 2, end: 6, text: '오늘 오늘 밤에 별이 별이 빛나' },
  { start: 6, end: 10, text: '잠을 못 자겠어 설레는 girl' },
  { start: 10, end: 14, text: 'My river and my roads, my sunshine' },
  { start: 14, end: 18, text: '나는 나는 그런가봐요' },
  { start: 18, end: 22, text: '그대 그대 말고 없는' },
  { start: 22, end: 26, text: 'Hold my hand and sing with me' },
  { start: 26, end: 30, text: '오늘 밤 강 위로 불빛이 반짝여' },
];

test('romanizes Hangul, Latin and (with a table) Han, unit by unit', () => {
  assert.equal(hangulSyllable('멋'), 'meot');
  assert.equal(hangulSyllable('a'), null);
  assert.deepEqual(romanizeLine("I'm 너").map((u) => u.letters), ["i'm", 'neo']);
  assert.deepEqual(romanizeLine('我愛你', { han: (c) => ({ 我: 'ngo', 你: 'nei' })[c] || null }).map((u) => u.letters), ['ngo', '', 'nei']);
});

test('free alignment places a window cut from the middle of the text', () => {
  // text "ab cd ef" (units ab, cd, ef); audio contains only "cd"
  const tokens = [1, 2, 3, 4, 5, 6], gaps = new Set([0, 2, 4, 6]);
  const T = 10, lp = new Float32Array(T * 7).fill(-8);
  const seq = [0, 0, 3, 3, 0, 4, 4, 0, 0, 0];
  seq.forEach((v, t) => { lp[t * 7 + v] = -0.05; });
  const r = forcedAlign(lp, T, 7, tokens, 0, { gaps, starPenalty: -2, free: true });
  assert.deepEqual(r.spans[2], [2, 3]);
  assert.deepEqual(r.spans[3], [5, 6]);
  assert.equal(r.spans[0][0], Infinity); // never visited
  assert.equal(r.spans[5][0], Infinity);
});

test('lines inside the window are timed at the true shift, word by word', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 50);
  live.run();
  // window: the newest 20 s (30–50 s): lines whose sung part lies fully inside are timed
  const timed = [...live.timed.keys()].sort((a, b) => a - b);
  assert.ok(timed.includes(2) && timed.includes(3) && timed.includes(4), `timed ${timed}`);
  for (const i of timed) {
    const tl = live.timed.get(i);
    assert.ok(Math.abs(tl.start - (LINES[i].start + 21)) < 0.06, `line ${i} at ${tl.start}`);
    assert.ok(tl.words.length >= 3);
    for (let k = 1; k < tl.words.length; k++) assert.ok(tl.words[k].start >= tl.words[k - 1].start);
    assert.ok(tl.words.every((w) => w.end > w.start));
  }
});

test('a line cut by the window edge is not timed from that window', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 37); // line 3 (35–39) is still being sung at the window's end
  live.run();
  assert.ok(!live.timed.has(3));
  assert.ok(live.timed.has(2));
});

test('instrumental audio (no singing) times nothing', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 50, { sing: () => false });
  live.run();
  assert.equal(live.timed.size, 0);
});

test('repeated text is timed only once its occurrence is known', () => {
  const rep = [...LINES.slice(0, 3), ...LINES.slice(0, 3).map((l) => ({ ...l, start: l.start + 40, end: l.end + 40 }))];
  const live = new LiveTiming(rep);
  feed(live, rep, 10, 10, 30, { sing: (i) => i < 3 });
  live.run();
  assert.equal(live.timed.size, 0); // the same three lines exist twice: which ones are these?
  live.run({ hintD: 10 });
  assert.deepEqual([...live.timed.keys()].sort(), [0, 1, 2]);
});

test('logSoftmax rows sum to one', () => {
  const x = Float32Array.from([1, 2, 3, 0, 0, 0]);
  logSoftmax(x, 2, 3);
  for (let t = 0; t < 2; t++) assert.ok(Math.abs(Math.exp(x[t * 3]) + Math.exp(x[t * 3 + 1]) + Math.exp(x[t * 3 + 2]) - 1) < 1e-6);
});

import { displayLines } from '../src/lyrics/align/display.js';

test('display lines: timed ones as timed, the rest shifted, in order without overlaps', () => {
  const lines = [
    { start: 0, end: 4, text: 'a', breakBefore: true },
    { start: 4, end: 8, text: 'b', breakBefore: false, words: [{ start: 4, end: 6, from: 0, to: 1 }] },
    { start: 8, end: 12, text: 'c', breakBefore: false },
    { start: 12, end: 16, text: 'd', breakBefore: false },
  ];
  // c was timed 1 s earlier than the shift says
  const timed = new Map([[2, { start: 29, end: 32.5, words: [{ start: 29, end: 32.5, from: 0, to: 1 }] }]]);
  const out = displayLines(lines, timed, 22);
  // b had to move earlier (before c) and later (after a): it fits between them, trimmed
  assert.deepEqual(out.map((l) => [l.start, l.end]), [[22, 26], [26, 29], [29, 32.5], [34, 38]]);
  assert.deepEqual(out[1].words, [{ start: 26, end: 28, from: 0, to: 1 }]); // moved with its line
  for (let i = 1; i < out.length; i++) assert.ok(out[i].start >= out[i - 1].end - 1e-9);
});

test('a line being sung keeps the timing it started with; lines still ahead take new timing', () => {
  const lines = [
    { start: 0, end: 4, text: 'a', breakBefore: true },
    { start: 4, end: 8, text: 'b', breakBefore: false },
    { start: 8, end: 12, text: 'c', breakBefore: false },
  ];
  const first = displayLines(lines, new Map(), 22); // shift only: b at 26–30
  // b's syllable timing arrives while b is being sung (now 27), and runs 2 s long into c
  const timed = new Map([[1, { start: 26.4, end: 32, words: [{ start: 26.4, end: 31, from: 0, to: 1 }, { start: 31, end: 32, from: 0, to: 1 }] }]]);
  const out = displayLines(lines, timed, 22, { shown: first, now: 27 });
  assert.deepEqual([out[1].start, out[1].end], [26, 30]); // as it started: no jump
  assert.equal(out[1].words, undefined);
  assert.deepEqual([out[2].start, out[2].end], [30, 34]); // c isn't pushed by the timing b didn't use
  // line c still ahead takes new timing
  const timed2 = new Map([[2, { start: 30.3, end: 34, words: [{ start: 30.3, end: 34, from: 0, to: 1 }] }]]);
  const out2 = displayLines(lines, timed2, 22, { shown: out, now: 28 });
  assert.equal(out2[2].start, 30.3);
  // after a seek back, nothing is held
  const back = displayLines(lines, timed, 22, { shown: out2, now: 10 });
  assert.equal(back[1].start, 26.4);
});

test('a line keeps the timing from the window where it sat most centrally', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 42);
  assert.ok(live.run().includes(2)); // window 22–42: line 2 (31–34.2) well inside
  feed(live, LINES, 21, 42, 50);
  assert.ok(!live.run().includes(2)); // window 30–50: line 2 near the start edge, kept as it was
  assert.ok(live.timed.has(2));
});

test("a line's last syllable soaking up the singing after it is trimmed, not rejected", () => {
  const live = new LiveTiming(LINES);
  // line 3's last syllable seems to go on for 7 s (the next lines aren't sung)
  feed(live, LINES, 21, 20, 50, { sing: (i) => i <= 3, holdLast: { line: 3, sec: 7 } });
  live.run();
  const t = live.timed.get(3);
  assert.ok(t, JSON.stringify(live.tried.get(3)));
  assert.ok(Math.abs(t.start - (LINES[3].start + 21)) < 0.06);
  assert.ok(t.end < t.start + (LINES[3].end - LINES[3].start) + 1.6, `end ${t.end}`); // not 7 s
});

test("a line whose last syllable is taken from the next line's singing is rejected", () => {
  const live = new LiveTiming(LINES);
  live.shifts = [21, 21, 21];
  // line 3's last syllable sung 1.5 s into where line 4 belongs (line 4 itself not sung)
  const audio = LINES.map((l, i) => (i === 3 ? { ...l, end: l.end + 2.4 } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 3 });
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  assert.equal(live.tried.get(3)?.reason, 'overrun', JSON.stringify(live.tried.get(3)));
  assert.ok(!live.timed.get(3) || live.timed.get(3).placed);
});

test('a line whose syllables are spread far wider than the lyrics say is rejected', () => {
  const live = new LiveTiming(LINES);
  // sung over 12 s instead of 4
  const audio = LINES.map((l, i) => (i === 3 ? { ...l, end: l.start + 12 } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 3 });
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  assert.ok(!live.timed.has(3));
  assert.equal(live.tried.get(3)?.reason, 'stretched');
});

test('a weak line more than 1 s from the agreed shift is rejected (one line off in a repeat)', () => {
  const live = new LiveTiming(LINES);
  live.shifts = [21, 21, 21];
  const audio = LINES.map((l, i) => (i === 3 ? { ...l, start: l.start + 2.4, end: l.end + 2.4 } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 3, weak: (i) => i === 3 });
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  // not timed on its own; at most placed where the agreed shift puts it (35 s), never at 37.4 s
  const t = live.timed.get(3);
  assert.ok(!t || (t.placed && t.start < 35 + 0.5 + 0.01), JSON.stringify(t));
  assert.equal(live.tried.get(3)?.reason, 'far');
  assert.ok(Math.abs(live.shift - 21) < 0.01);
});

test('lines not timed say why: a line sung only faintly is too weak', () => {
  const live = new LiveTiming(LINES);
  const { q, n } = fakeEmissions(LINES, 21, 20, 50);
  // make line 3's letters barely heard: their probability drops to e^-9
  for (let i = 0; i < n; i++) {
    const t = 20 + i * FRAME;
    if (t >= 35 && t < 38.5) for (let v = 1; v < V; v++) if (q[i * V + v] === 1) { q[i * V + v] = 90; q[i * V] = 1; }
  }
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  assert.ok(!live.timed.has(3));
  assert.ok(['weak', undefined].includes(live.tried.get(3)?.reason), JSON.stringify(live.tried.get(3)));
  assert.ok(live.timed.has(2) && live.timed.has(4));
});

test("an untimed line isn't delayed by the previous timed line's tail: the tail is trimmed", () => {
  // real case (Gee lines 5 and 6): line 5 timed 44.1–46.72, line 6 belongs at 46.43
  const lines = [
    { start: 22.35, end: 24.8, text: 'a', breakBefore: false },
    { start: 24.8, end: 27.23, text: 'b', breakBefore: false },
  ];
  const timed = new Map([[0, { start: 44.1, end: 46.72, words: [{ start: 44.1, end: 45, from: 0, to: 1 }, { start: 45.2, end: 46.72, from: 0, to: 1 }] }]]);
  const out = displayLines(lines, timed, 21.63);
  assert.ok(Math.abs(out[1].start - 46.43) < 1e-9, `line 6 at ${out[1].start}`);
  assert.ok(Math.abs(out[0].end - 46.43) < 1e-9, `line 5 ends ${out[0].end}`);
});

test('with the shift known, a chorus repeated 24 s later is not tried for this one', () => {
  // second chorus (lines 3–5) repeats the first (lines 0–2) 24 s later; the first is being sung
  const rep = [...LINES.slice(0, 3), ...LINES.slice(0, 3).map((l) => ({ ...l, start: l.start + 24, end: l.end + 24 }))];
  const live = new LiveTiming(rep);
  live.shifts = [10, 10, 10];
  feed(live, rep, 10, 8, 28, { sing: (i) => i < 3 });
  live.run();
  assert.deepEqual([...live.timed.keys()].sort(), [0, 1, 2]);
  assert.ok(live.lastRun.picked.every((i) => i < 3), `tried ${live.lastRun.picked}`);
});

test('a faint line 0.8 s off the shift its neighbours agree on is rejected; a clear one is kept', () => {
  for (const [faint, timed] of [[true, false], [false, true]]) {
    const live = new LiveTiming(LINES);
    live.shifts = [21, 21, 21];
    const audio = LINES.map((l, i) => (i === 3 ? { ...l, start: l.start + 0.8, end: l.end + 0.8 } : l));
    const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 3, weak: (i) => faint && i === 3 });
    live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
    live.run();
    // faint: not timed on its own (it may still be placed at the agreed shift)
    assert.equal(live.timed.get(3)?.placed === false, timed, `faint ${faint}: ${JSON.stringify(live.tried.get(3))}`);
  }
});

test('an edit in the video: two lines in a row agreeing on a new shift move it', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 36, { sing: (i) => i <= 2 }); // lines 1–2 at d = 21
  live.run();
  assert.ok(Math.abs(live.shift - 21) < 0.1);
  // from line 3 on, the video has 4 s more (an inserted scene): one line alone isn't enough
  const after = LINES.map((l, i) => (i >= 3 ? { ...l, start: l.start + 4, end: l.end + 4 } : l));
  const { q, n } = fakeEmissions(after, 21, 36, 64, { sing: (i) => i >= 3 });
  const per = Math.round(5.85 / FRAME);
  for (let i = 0; i < n; i += per) {
    const T = Math.min(per, n - i);
    live.addEmissions({ t0: 36 + i * FRAME, frameSec: FRAME, T, V, data: q.subarray(i * V, (i + T) * V) });
    live.run();
  }
  assert.ok(Math.abs(live.shift - 25) < 0.1, `shift ${live.shift}`);
  assert.ok(live.timed.has(4) && Math.abs(live.timed.get(4).start - (LINES[4].start + 25)) < 0.06);
});

test('an edit is followed even when the lines after it are heard only faintly', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 36, { sing: (i) => i <= 2 });
  live.run();
  const after = LINES.map((l, i) => (i >= 3 ? { ...l, start: l.start + 4, end: l.end + 4 } : l));
  const { q, n } = fakeEmissions(after, 21, 36, 64, { sing: (i) => i >= 3, weak: (i) => i >= 3 });
  const per = Math.round(5.85 / FRAME);
  for (let i = 0; i < n; i += per) {
    const T = Math.min(per, n - i);
    live.addEmissions({ t0: 36 + i * FRAME, frameSec: FRAME, T, V, data: q.subarray(i * V, (i + T) * V) });
    live.run();
  }
  assert.ok(Math.abs(live.shift - 25) < 0.1, `shift ${live.shift}`);
  assert.ok(live.timed.has(3) && live.timed.has(4), [...live.timed.keys()].join());
});

test('"gee" is read as sung, and bracketed backing vocals can be left out', () => {
  assert.deepEqual(romanizeLine('Oh gee, baby').filter((u) => u.letters).map((u) => u.letters), ['oh', 'ji', 'baby']);
  const units = romanizeLine('(설레는 나는) 설레는 나는요', { skipBrackets: true });
  const lettered = units.filter((u) => u.letters).map((u) => u.letters).join(' ');
  assert.equal(lettered, 'seol re neun na neun yo');
  // the bracketed characters are still units (shown on screen), just without letters
  assert.equal(units.length, romanizeLine('(떨리는 나는) 떨리는 나는요').length);
});

test('a line whose backing-vocal part is bracketed is timed by its lead part', () => {
  const lines = [...LINES.slice(0, 3), { start: 14, end: 18, text: '(어디로 가죠) 나는 나는 그런가봐요' }, ...LINES.slice(4)];
  const sung = LINES; // the lead sings only the unbracketed part (LINES[3] has the same text)
  const live = new LiveTiming(lines);
  const { q, n } = fakeEmissions(sung, 21, 20, 50);
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  assert.ok(live.timed.has(3), JSON.stringify(live.tried.get(3)));
  assert.ok(Math.abs(live.timed.get(3).start - (14 + 21)) < 0.06);
});

test('lines not timed on their own get syllable timing inside their known position', () => {
  const live = new LiveTiming(LINES);
  live.shifts = [21, 21, 21];
  // line 3's last syllable runs past the window's end, so it can't be timed on its own yet
  feed(live, LINES, 21, 20, 45.5, { sing: (i) => i <= 3, holdLast: { line: 3, sec: 7 } });
  live.run();
  assert.equal(live.tried.get(3)?.reason, 'edge');
  const t = live.timed.get(3);
  assert.ok(t && t.placed, JSON.stringify(t));
  assert.ok(Math.abs(t.start - (LINES[3].start + 21)) < 0.06, `start ${t.start}`);
  assert.ok(t.words.length >= 5);
  for (let k = 1; k < t.words.length; k++) assert.ok(t.words[k].start > t.words[k - 1].start);
  assert.ok(Math.abs(live.shift - 21) < 0.01); // placed lines never move the shift
});

test('a line whose letters are not heard at all keeps the even sweep', () => {
  const live = new LiveTiming(LINES);
  live.shifts = [21, 21, 21];
  feed(live, LINES, 21, 20, 50, { sing: (i) => i !== 3 });
  live.run();
  assert.ok(!live.timed.has(3));
});

test('English words fill letter by letter, as their letters are sung', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 50);
  live.run();
  const t = live.timed.get(2); // 'My river and my roads, my sunshine'
  assert.ok(t, 'line 2 timed');
  const sunshine = LINES[2].text.indexOf('sunshine');
  const parts = t.words.filter((w) => w.from >= sunshine && w.to <= sunshine + 8);
  assert.equal(parts.length, 8); // one per letter
  for (let k = 1; k < parts.length; k++) assert.ok(parts[k].start > parts[k - 1].start);
  // Hangul stays one unit per syllable
  const t3 = live.timed.get(3);
  assert.ok(t3.words.every((w) => w.to - w.from === 1));
});

test('a syllable stops sweeping where the voice goes quiet, not across a pause to the next one', () => {
  const lines = [{ start: 0, end: 8, text: 'ab', breakBefore: true }];
  // a sung 10.0–10.8, silence 10.8–12.0, b sung 12.0–13.0 (silence after); the aligner held a until b
  const level = (t) => (t >= 10 && t < 10.8) || (t >= 12 && t < 13) ? 0.03 : 0.001;
  const timed = new Map([[0, { start: 10, end: 14, words: [{ start: 10, end: 12, from: 0, to: 1 }, { start: 12, end: 14, from: 1, to: 2 }] }]]);
  const out = displayLines(lines, timed, 10, { level });
  assert.deepEqual(out[0].words.map((w) => [w.start, w.end]), [[10, 10.8], [12, 13]]);
  assert.equal(out[0].end, 13);
  // a short dip (one 0.1 s frame) is not a pause; no loudness heard leaves the timing alone
  const dip = (t) => (Math.abs(t - 10.5) < 0.01 ? 0.001 : level(t));
  assert.equal(displayLines(lines, timed, 10, { level: dip })[0].words[0].end, 10.8);
  assert.equal(displayLines(lines, timed, 10, { level: () => undefined })[0].words[0].end, 12);
});

test("a line isn't placed with its last syllable after the next line should have begun", () => {
  const live = new LiveTiming(LINES);
  live.shifts = [21, 21, 21];
  // line 3 sung 2.4 s longer than the lyrics say: its end lands in where line 4 belongs
  const audio = LINES.map((l, i) => (i === 3 ? { ...l, end: l.end + 2.4 } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 3 });
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(3);
  assert.ok(!t || t.words[t.words.length - 1].start < LINES[3].end + 21, JSON.stringify(t));
});

test('one line alone does not set the shift: two lines must agree', () => {
  const live = new LiveTiming(LINES);
  live.shifts = [19.2];
  assert.equal(live.shift, null);
  live.shifts = [19.2, 12.7];
  assert.equal(live.shift, null); // they disagree: neither is trusted yet
  live.shifts = [19.2, 12.7, 12.6];
  assert.ok(Math.abs(live.shift - 12.65) < 0.06, String(live.shift));
  live.shifts = [21, 21, 21];
  assert.equal(live.shift, 21);
});

test("a line without syllable timing sweeps only until the singing stops, not through the silence after", () => {
  const lines = [{ start: 0, end: 6, text: 'abcdef', breakBefore: true }, { start: 6, end: 8, text: 'g', breakBefore: false }];
  // sung 10–14, quiet 14–16 (line b at 16)
  const level = (t) => (t >= 10 && t < 14) || t >= 16 ? 0.05 : 0.001;
  const out = displayLines(lines, new Map(), 10, { level });
  assert.equal(out[0].start, 10);
  assert.equal(out[0].end, 14);
  assert.equal(out[1].start, 16);
  // nothing heard: as the lyrics say
  assert.equal(displayLines(lines, new Map(), 10, { level: () => undefined })[0].end, 16);
});

test("a line the lyrics give too short an end is still timed, measured up to the next line", () => {
  // Better Now's lyric file: a line lasts 0.75 s, sung for ~2.5 s
  const lyrics = LINES.map((l, i) => (i === 3 ? { ...l, end: l.start + 0.75 } : l));
  const audio = LINES.map((l, i) => (i === 3 ? { ...l, end: l.start + 3.75 } : l));
  const live = new LiveTiming(lyrics);
  live.shifts = [21, 21, 21];
  const { q, n } = fakeEmissions(audio, 21, 20, 50, { sing: (i) => i <= 4 });
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(3);
  assert.ok(t && t.placed === false, JSON.stringify(live.tried.get(3)));
  assert.ok(Math.abs(t.start - 35) < 0.1, String(t.start));
});

test('a line timed before any two agreed is dropped once the others agree on a different shift', () => {
  const live = new LiveTiming(LINES);
  // line 0 was matched 7.6 s off before anything else was timed
  live.timed.set(0, { start: LINES[0].start + 13.4, end: LINES[0].end + 13.4, words: [], logp: -2.5, margin: 1, placed: false, unverified: true });
  live.shifts = [13.4];
  feed(live, LINES, 21, 20, 50, { sing: (i) => i >= 1 });
  live.run();
  assert.ok(Math.abs(live.shift - 21) < 0.1, String(live.shift));
  assert.ok(!live.timed.has(0), 'the wrong early line is dropped');
  assert.ok(live.timed.has(2) && !live.timed.get(2).unverified, 'lines that agree are kept');
});

test('a line swept evenly skips quiet backing vocals before and after its main singing', () => {
  // Starboy: a line given 8.8 s from the end of the line before; 3 s of quiet
  // "ha ha" first, sung 3.3–4.6 s in, quiet again after
  const lines = [{ start: 0, end: 8.8, text: 'Look at the city lights', breakBefore: true }, { start: 8.8, end: 12, text: 'next', breakBefore: false }];
  const level = (t) => (t >= 103.3 && t < 104.6 ? 0.15 : t >= 100 && t < 108.8 ? 0.03 : 0.001);
  const out = displayLines(lines, new Map(), 100, { level });
  assert.ok(Math.abs(out[0].start - 103.3) < 0.01, String(out[0].start));
  assert.ok(Math.abs(out[0].end - 104.6) < 0.01, String(out[0].end));
  // a softer stretch shorter than 1 s, or not much quieter, is part of the line
  const short = (t) => (t >= 100.5 && t < 104.6 ? 0.15 : t >= 100 && t < 108.8 ? 0.03 : 0.001);
  assert.equal(displayLines(lines, new Map(), 100, { level: short })[0].start, 100);
});

test('the timing model counts the seconds of singing it has heard', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 30);
  assert.ok(Math.abs(live.heardSec - 10) < 0.05, String(live.heardSec));
  feed(live, LINES, 21, 25, 35); // overlapping frames count once
  assert.ok(Math.abs(live.heardSec - 15) < 0.05, String(live.heardSec));
});

test('two timed lines that overlap meet at the quietest moment between them', () => {
  // All Eyes On Me: line b timed from 59.8 while line a still has letters until 60.6; the singing
  // dips at 60.1, where the lyric file puts the line break
  const lines = [{ start: 0, end: 2, text: 'abcd', breakBefore: true }, { start: 2, end: 4, text: 'efgh', breakBefore: false }];
  const w = (k, s, e) => ({ start: s, end: e, from: k, to: k + 1 });
  const a = { start: 58.4, end: 60.6, words: [w(0, 58.4, 58.9), w(1, 58.9, 59.4), w(2, 59.4, 59.8), w(3, 59.8, 60.6)] };
  const b = { start: 59.8, end: 62.3, words: [w(0, 59.8, 60.2), w(1, 60.2, 61), w(2, 61, 61.6), w(3, 61.6, 62.3)] };
  const level = (t) => (Math.abs(t - 60.1) < 0.01 ? 0.02 : 0.1);
  const out = displayLines(lines, new Map([[0, a], [1, b]]), 58, { level });
  assert.ok(Math.abs(out[0].end - 60.1) < 0.01, `a ends ${out[0].end}`);
  assert.ok(Math.abs(out[1].start - 60.1) < 0.01, `b starts ${out[1].start}`);
  assert.ok(out[0].words.every((x) => x.end <= 60.1 + 1e-9));
  assert.ok(out[1].words.every((x) => x.start >= 60.1 - 1e-9));
  for (let k = 1; k < 4; k++) assert.ok(out[1].words[k].start > out[1].words[k - 1].start);
  assert.ok(Math.abs(out[1].words[3].end - 62.3) < 0.01); // b's end stays
});

test('lines appended later are timed like the first ones', () => {
  const live = new LiveTiming(LINES.slice(0, 3));
  live.shifts = [21, 21, 21];
  live.appendLines(LINES.slice(3));
  feed(live, LINES, 21, 20, 50);
  live.run();
  assert.equal(live.lines.length, LINES.length);
  assert.ok(live.timed.has(4), JSON.stringify(live.tried.get(4)));
  assert.ok(Math.abs(live.timed.get(4).start - (LINES[4].start + 21)) < 0.1);
});

test('lines inserted before others keep their timing under their new indexes', () => {
  const live = new LiveTiming([LINES[2], LINES[4]]);
  live.timed.set(1, { start: 43, end: 46, words: [], logp: -2, margin: 1, placed: false });
  live.insertLines([LINES[2], LINES[3], LINES[4]]); // LINES[3] inserted between
  assert.equal(live.lines.length, 3);
  assert.equal(live.timed.get(2)?.start, 43); // LINES[4]'s timing, now at index 2
  assert.ok(!live.timed.has(1));
  assert.equal(live.units.length, 3);
});

test('how much of the lyrics the timing model can read', () => {
  assert.equal(new LiveTiming(LINES).alignableShare, 1);
  const other = [{ start: 0, end: 2, text: 'привет' }, { start: 2, end: 4, text: 'สวัสดี' }, { start: 4, end: 6, text: 'hello' }];
  assert.ok(Math.abs(new LiveTiming(other).alignableShare - 1 / 3) < 1e-9);
});

test('a bracketed backing part gets sweep time between the words around it', () => {
  const text = 'Hold my hand (I wanna know) sing with me';
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text } : l));
  const live = new LiveTiming(lines); // brackets left out of the alignment (default)
  live.shifts = [21, 21, 21];
  const { q, n } = fakeEmissions(lines, 21, 20, 50); // the backing part is sung too
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(5);
  assert.ok(t, JSON.stringify(live.tried.get(5)));
  const k = t.words.findIndex((w) => w.from === text.indexOf('I wanna'));
  assert.ok(k > 0, JSON.stringify(t.words));
  const w = t.words[k];
  assert.equal(w.to, text.indexOf('know') + 4);
  assert.ok(w.end - w.start >= 0.3, `${w.start}–${w.end}`);
  assert.ok(t.words[k - 1].end <= w.start + 1e-9 && w.end <= t.words[k + 1].start + 1e-9);
});

test('a bracketed part ending the line sweeps after the last word', () => {
  const text = 'Hold my hand and sing (I wanna know)';
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text } : l));
  const live = new LiveTiming(lines);
  live.shifts = [21, 21, 21];
  const { q, n } = fakeEmissions(lines, 21, 20, 50);
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(5);
  assert.ok(t, JSON.stringify(live.tried.get(5)));
  const w = t.words[t.words.length - 1];
  assert.equal(w.from, text.indexOf('I wanna'));
  assert.ok(w.end - w.start >= 0.3 && t.end >= w.end - 1e-9);
});

test('lines after an edit that were timed with the old shift are dropped when the edit is found', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 36, { sing: (i) => i <= 2 });
  live.run();
  // What is Love: a later line was timed at the old shift (weak, a chorus) before the edit showed
  live.timed.set(6, { start: LINES[6].start + 21, end: LINES[6].end + 21, words: [], logp: -4, margin: 99, placed: false });
  const after = LINES.map((l, i) => (i >= 3 ? { ...l, start: l.start + 4, end: l.end + 4 } : l));
  const { q, n } = fakeEmissions(after, 21, 36, 64, { sing: (i) => i >= 3 });
  const per = Math.round(5.85 / FRAME);
  for (let i = 0; i < n; i += per) {
    const T = Math.min(per, n - i);
    live.addEmissions({ t0: 36 + i * FRAME, frameSec: FRAME, T, V, data: q.subarray(i * V, (i + T) * V) });
    live.run();
  }
  assert.ok(Math.abs(live.shift - 25) < 0.1, `shift ${live.shift}`);
  const t = live.timed.get(6);
  assert.ok(!t || Math.abs(t.start - (LINES[6].start + 25)) < 0.1, JSON.stringify(t));
});

test('Spanish words fill letter by letter too, accents and all', () => {
  const text = 'Mi corazón late por ti';
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text } : l));
  const live = new LiveTiming(lines);
  live.shifts = [21, 21, 21];
  const { q, n } = fakeEmissions(lines, 21, 20, 50);
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(5);
  assert.ok(t, JSON.stringify(live.tried.get(5)));
  const at = text.indexOf('corazón');
  assert.equal(t.words.filter((w) => w.from >= at && w.to <= at + 7).length, 7);
});

import { betterReading } from '../src/lyrics/align/live.js';
import { hanziForms } from '../src/lyrics/hanzi-fold.js';

test('each reading of the lyrics keeps a score of how well its letters are heard', () => {
  const live = new LiveTiming(LINES);
  feed(live, LINES, 21, 20, 50);
  live.run();
  assert.ok(live.score.n >= 3, JSON.stringify(live.score));
  assert.ok(live.score.sum / live.score.n > -3);
});

test('the reading that matches the singing better wins once both have been heard enough', () => {
  const s = (mean, n) => ({ sum: mean * n, n });
  assert.equal(betterReading(s(-3, 2), s(-1, 2)), null); // not enough heard yet
  assert.equal(betterReading(s(-3, 5), s(-1.5, 5)), 'alt');
  assert.equal(betterReading(s(-2, 5), s(-1.9, 5)), 'primary'); // too close to switch
  // the other reading already times lines and this one none: no waiting for 4 lines each
  // (傾城: Cantonese timed nothing; Mandarin's lines waited until 2 of them had been sung)
  assert.equal(betterReading(s(-3, 2), s(-1.8, 4), { primaryTimed: 0, altTimed: 2 }), 'alt');
  assert.equal(betterReading(s(-3, 2), s(-1.8, 4), { primaryTimed: 0, altTimed: 1 }), null); // one line could be chance
  assert.equal(betterReading(s(-1.5, 2), s(-1.8, 4), { primaryTimed: 0, altTimed: 2 }), null); // not heard better
});

test('Simplified or Traditional characters', () => {
  assert.deepEqual(hanziForms('我爱你们'), { traditional: 0, simplified: 2 });
  assert.deepEqual(hanziForms('我愛你們'), { traditional: 2, simplified: 0 });
});

test('sung in Mandarin, the Mandarin reading scores clearly higher than the Cantonese one', () => {
  const zh = [
    { start: 2, end: 6, text: '我爱你中国' }, { start: 6, end: 10, text: '你是我的心' },
    { start: 10, end: 14, text: '我们在一起' }, { start: 14, end: 18, text: '明天会更好' },
    { start: 18, end: 22, text: '我爱你中国' }, { start: 22, end: 26, text: '你是我的心' },
  ];
  const mandarin = { 我: 'wo', 爱: 'ai', 你: 'ni', 中: 'jong', 国: 'guo', 是: 'shi', 的: 'de', 心: 'shin', 们: 'men', 在: 'zai', 一: 'yi', 起: 'chi', 明: 'ming', 天: 'tian', 会: 'hui', 更: 'geng', 好: 'hao' };
  const cantonese = { 我: 'ngo', 爱: 'oi', 你: 'nei', 中: 'jung', 国: 'gwok', 是: 'si', 的: 'dik', 心: 'sam', 们: 'mun', 在: 'joi', 一: 'yat', 起: 'hei', 明: 'ming', 天: 'tin', 会: 'wui', 更: 'gang', 好: 'hou' };
  const reader = (t) => (c) => t[c] || null;
  const m = new LiveTiming(zh, { han: reader(mandarin) }), c = new LiveTiming(zh, { han: reader(cantonese) });
  for (const live of [m, c]) { feed(live, zh, 21, 20, 50, { han: reader(mandarin) }); live.run(); }
  assert.equal(betterReading(c.score, m.score), 'alt', JSON.stringify([m.score, c.score]));
  assert.equal(betterReading(m.score, c.score), 'primary');
});

test('a timing model given Japanese kanji readings uses them', () => {
  const ja = { 君: 'kun|kimi', 心: 'shin|kokoro' };
  const live = new LiveTiming([{ start: 0, end: 2, text: '君の心' }], { ja });
  assert.deepEqual(live.units[0].map((u) => u.letters), ['kimi', 'no', 'kokoro']);
  // lines added later too (transcribed lyrics)
  live.appendLines([{ start: 2, end: 4, text: '心' }]);
  assert.deepEqual(live.units[1].map((u) => u.letters), ['kokoro']);
});

test("a line whose last word's letters run into the next line's singing is rejected", () => {
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand and sing Monday' } : l));
  const live = new LiveTiming(lines);
  live.shifts = [21, 21, 21];
  // the "M" sung in time, "onday" 1.5 s into where line 6 belongs (line 6 itself not sung)
  const audio = [...lines.slice(0, 5), { ...lines[5], text: 'Hold my hand and sing M' }, { start: 27.5, end: 28.5, text: 'onday' }];
  const { q, n } = fakeEmissions(audio, 21, 20, 60);
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  assert.equal(live.tried.get(5)?.reason, 'overrun', JSON.stringify([live.tried.get(5), live.timed.get(5)?.start]));
  assert.ok(!live.timed.get(5) || live.timed.get(5).placed);
});

test('a long line swept evenly takes its timing if it arrives just as the line begins', () => {
  const lines = [
    { start: 0, end: 4, text: 'a', breakBefore: true },
    { start: 4, end: 13, text: 'b', breakBefore: false }, // 9 s: timed only once all of it is heard
    { start: 13, end: 17, text: 'c', breakBefore: false },
  ];
  const first = displayLines(lines, new Map(), 22); // shift only: b at 26–35
  const timed = new Map([[1, { start: 25.6, end: 34.5, words: [{ start: 25.6, end: 30, from: 0, to: 1 }] }]]);
  // its timing arrives 0.4 s into its sweep: taken (it starts 0.4 s earlier than the shift said)
  const out = displayLines(lines, timed, 22, { shown: first, now: 26.4 });
  assert.equal(out[1].start, 25.6);
  assert.equal(out[1].words.length, 1);
  // 3 s into its sweep: too late, kept as it started
  const late = displayLines(lines, timed, 22, { shown: first, now: 29 });
  assert.equal(late[1].start, 26);
  assert.equal(late[1].words, undefined);
});

test("a duet's bracketed part sung over the main line is timed where it's sung", () => {
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand (sing with me)' } : l));
  // the main part over the line as usual; the bracket sung over its second half (another voice)
  const audio = lines.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand' } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 60);
  const letters = [...'singwithme'];
  const a = 22 + 21 + 1.6, b = 22 + 21 + 3.2;
  letters.forEach((ch, k) => {
    const i0 = Math.round((a + ((b - a) * k) / letters.length - 20) / FRAME);
    for (let i = i0; i < i0 + 2; i++) { q[i * V] = Math.max(q[i * V], 60); q[i * V + VOCAB[ch]] = 1; }
  });
  for (const overlapBrackets of [true, false]) {
    const live = new LiveTiming(lines, { overlapBrackets });
    live.shifts = [21, 21, 21];
    live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
    live.run();
    const t = live.timed.get(5);
    assert.ok(t, JSON.stringify(live.tried.get(5)));
    const br = t.words.filter((w) => w.bracket);
    if (overlapBrackets) {
      assert.ok(br.length >= 3 && br.every((w) => w.overlap), JSON.stringify(br));
      assert.ok(Math.abs(br[0].start - a) < 0.3, `bracket starts ${br[0].start}, sung at ${a}`);
      assert.equal(br[0].from, lines[5].text.indexOf('('));
      assert.equal(br.at(-1).to, lines[5].text.length);
    } else {
      assert.ok(br.every((w) => !w.overlap)); // swept after the main part, as before
    }
  }
});

test("a timing model given the song's language reads numbers in it", () => {
  const live = new LiveTiming([{ start: 0, end: 2, text: '22' }], { lang: 'spanish' });
  assert.equal(live.units[0][0].letters, 'veintidos');
  live.appendLines([{ start: 2, end: 4, text: '3' }]);
  assert.equal(live.units[1][0].letters, 'tres');
});

test("a duet's bracketed part sung quickly is timed where it's sung, not spread over the line", () => {
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand (sing with me)' } : l));
  const audio = lines.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand' } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 60);
  const put = (ch, t, qv) => {
    const i0 = Math.round((t - 20) / FRAME);
    for (let i = i0; i < i0 + 2; i++) q[i * V + VOCAB[ch]] = Math.min(q[i * V + VOCAB[ch]], qv);
  };
  // sung in 1 s at the line's start (as in 隔離)…
  const a = 22 + 21, letters = [...'singwithme'];
  letters.forEach((ch, k) => put(ch, a + (1.0 * k) / letters.length, 25));
  // …and its last sounds heard again, clearly, over the rest of the line (other singing)
  [...'withme'].forEach((ch, k) => put(ch, a + 1.8 + 0.25 * k, 1));
  const live = new LiveTiming(lines, { overlapBrackets: true });
  live.shifts = [21, 21, 21];
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const br = live.timed.get(5)?.words.filter((w) => w.overlap) ?? [];
  assert.ok(br.length >= 3, JSON.stringify([live.timed.get(5)?.words, live.tried.get(5)]));
  assert.ok(br.at(-1).start - br[0].start <= 3 * 0.8 + 0.5, `spread ${br[0].start} → ${br.at(-1).start}`);
});

test('a line timed again replaces its own shift: one line never agrees with itself', () => {
  const live = new LiveTiming(LINES);
  // 十分．愛: line 15 sung 8 s after its lyric start (a silence the lyric file counts in it),
  // timed twice from two windows; the lines around it agree on 0.8 s
  live.noteShift(1, 0.81);
  live.noteShift(15, 8.06);
  live.noteShift(16, 0.79);
  live.noteShift(15, 8.06);
  live.noteShift(16, 0.79);
  live.noteShift(17, 1.33);
  assert.ok(Math.abs(live.shift - 0.8) < 0.05, String(live.shift));
  assert.deepEqual(live.shifts, [0.81, 8.06, 0.79, 1.33]); // one per line, in the order last timed
  // shifts set as a list (an edit in the video, or tests) still agree as before
  live.shifts = [21, 21, 21];
  assert.equal(live.shift, 21);
});

test("a duet's bracketed part is looked for where the other voice is heard, even before its line", () => {
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand (sing with me)' } : l));
  const audio = lines.map((l, i) => (i === 5 ? { ...l, text: 'Hold my hand' } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 60);
  // the other singer sings the bracket 1 s before the main line starts (隔離 at 2:41)
  const a = 22 + 21 - 1, letters = [...'singwithme'];
  letters.forEach((ch, k) => {
    const i0 = Math.round((a + (0.9 * k) / letters.length - 20) / FRAME);
    for (let i = i0; i < i0 + 2; i++) q[i * V + VOCAB[ch]] = 1;
  });
  const run = (voiceRuns) => {
    const live = new LiveTiming(lines, { overlapBrackets: true });
    live.voiceRuns = voiceRuns;
    live.shifts = [21, 21, 21];
    live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
    live.run();
    return live.timed.get(5)?.words.filter((w) => w.overlap) ?? [];
  };
  const br = run((i) => (i === 5 ? [[a - 0.1, a + 1.0]] : null));
  assert.ok(br.length >= 3 && Math.abs(br[0].start - a) < 0.3, JSON.stringify(br));
  // the other voice is heard there but the bracket's words aren't: swept evenly over it
  const silent = run((i) => (i === 5 ? [[46, 47.5]] : null));
  assert.ok(silent.length >= 3, JSON.stringify(silent));
  assert.ok(Math.abs(silent[0].start - 46) < 0.05 && Math.abs(silent.at(-1).end - 47.5) < 0.05, JSON.stringify(silent));
});

test("where two timed lines meet, a bracketed part sung over the later one keeps its times", () => {
  const lines = [{ start: 0, end: 3, text: 'aaa' }, { start: 3, end: 6, text: 'bbb (xy)' }];
  const timed = new Map([
    [0, { start: 0, end: 3, words: [{ start: 0, end: 3, from: 0, to: 3 }] }],
    // the later line timed from 2.5 s (overlapping the first), its bracket sung 1.5–2.5 s
    [1, { start: 2.5, end: 6, words: [{ start: 2.5, end: 6, from: 0, to: 3 },
      { start: 1.5, end: 2, from: 4, to: 6, bracket: true, overlap: true }, { start: 2, end: 2.5, from: 6, to: 8, bracket: true, overlap: true }] }],
  ]);
  const level = (t) => (Math.abs(t - 2.8) < 0.06 ? 0.001 : 0.1); // quiet at 2.8 s: they meet there
  const out = displayLines(lines, timed, 0, { level });
  assert.ok(Math.abs(out[1].start - 2.8) < 0.11, `meets at ${out[1].start}`);
  const br = out[1].words.filter((w) => w.overlap);
  assert.deepEqual(br.map((w) => [w.start, w.end]), [[1.5, 2], [2, 2.5]]);
});

test("a duet's bracket as long as the phrase before it is sung with that phrase", () => {
  // 隔離: a 3-character phrase, then a 3-character bracket the other singer sings over it
  const han = (c) => ({ 甲: 'ka', 乙: 'pi', 丙: 'tu', 丁: 'no', 戊: 'me', 己: 'ri', 庚: 'sa', 辛: 'vo', 壬: 'le', 癸: 'mu' })[c] || null;
  const text = '甲乙丙 （丁戊己） 庚辛壬癸';
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text } : l));
  const audio = lines.map((l, i) => (i === 5 ? { ...l, text: '甲乙丙 庚辛壬癸' } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 60, { han });
  const live = new LiveTiming(lines, { han, overlapBrackets: true });
  live.shifts = [21, 21, 21];
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(5);
  assert.ok(t, JSON.stringify(live.tried.get(5)));
  const main = t.words.filter((w) => !w.bracket).slice(0, 3), br = t.words.filter((w) => w.overlap);
  assert.equal(br.length, 3, JSON.stringify(t.words));
  br.forEach((w, k) => assert.ok(Math.abs(w.start - main[k].start) < 1e-9, `${k}: ${w.start} vs ${main[k].start}`));
  // the last bracket syllable covers the closing bracket
  assert.equal(br.at(-1).to, text.indexOf('）') + 1);
});

test("a duet's bracket shorter than the phrase before it goes with that phrase's end", () => {
  const han = (c) => ({ 甲: 'ka', 乙: 'pi', 丙: 'tu', 丁: 'no', 戊: 'me', 庚: 'sa', 辛: 'vo' })[c] || null;
  const text = '庚辛甲乙丙 （丁戊）';
  const lines = LINES.map((l, i) => (i === 5 ? { ...l, text } : l));
  const audio = lines.map((l, i) => (i === 5 ? { ...l, text: '庚辛甲乙丙' } : l));
  const { q, n } = fakeEmissions(audio, 21, 20, 60, { han });
  const live = new LiveTiming(lines, { han, overlapBrackets: true });
  live.shifts = [21, 21, 21];
  live.addEmissions({ t0: 20, frameSec: FRAME, T: n, V, data: q });
  live.run();
  const t = live.timed.get(5);
  const main = t.words.filter((w) => !w.bracket), br = t.words.filter((w) => w.overlap);
  assert.equal(br.length, 2);
  assert.ok(Math.abs(br[0].start - main[3].start) < 1e-9 && Math.abs(br[1].start - main[4].start) < 1e-9, JSON.stringify(t.words));
});

test("with nothing placing the song yet, a line far from where the video's length puts it must be clear", () => {
  // This Is America: a faint line from the middle matched the choir intro 50 s off, in a video as
  // long as the song, and every other line showed 50 s early with it. (Made-up lines.)
  const song = [
    { start: 5, end: 9, text: 'Hold my hand and sing with me' },
    { start: 9, end: 13, text: 'My river and my roads, my sunshine' },
    { start: 60, end: 64, text: 'We ride along the silver shore' },
    { start: 64, end: 68, text: 'Under lanterns burning low' },
  ];
  const sung = [{ start: 10, end: 14, text: song[2].text }]; // its words, faintly, in an intro at 10 s
  const range = { from: -15, to: 16 };
  const without = new LiveTiming(song);
  feed(without, sung, 0, 0, 25, { weak: () => true });
  without.run();
  assert.ok(Math.abs(without.timed.get(2)?.start - 10) < 0.5, 'without the range it is timed 50 s off');
  const live = new LiveTiming(song);
  feed(live, sung, 0, 0, 25, { weak: () => true });
  live.run({ range });
  assert.equal(live.timed.has(2), false);
  assert.equal(live.tried.get(2)?.reason, 'outside');
  // a hint from elsewhere (auto-sync) still lets it be timed
  live.run({ hintD: -50, range });
  assert.ok(Math.abs(live.timed.get(2)?.start - 10) < 0.5);
  // 四月物語: a video as long as the song, sung 41.6 s later: a clearly heard line is timed at once
  const clear = new LiveTiming(song);
  feed(clear, [{ start: 2, end: 6, text: song[0].text }], 40, 0, 50);
  clear.run({ range });
  assert.ok(Math.abs(clear.timed.get(0)?.start - 42) < 0.5, String(clear.timed.get(0)?.start));
});

test('a line timed before a line the song has already sung is rejected, however clearly heard', () => {
  // This Is America: a short line was timed clearly 5.8 s early, at an earlier line's identical
  // words, before the lines between; the line before it then vanished as it began. (Made-up lines.)
  const song = [
    { start: 2, end: 5, text: 'Hold my hand and sing with me' },
    { start: 6, end: 9, text: 'My river and my roads, my sunshine' },
    { start: 12, end: 14, text: 'Under lanterns burning low' },
    { start: 16, end: 18, text: 'We ride along the silver shore' },
  ];
  const live = new LiveTiming(song);
  live.shifts = [0, 0, 0];
  live.timed.set(2, { start: 12, end: 14, words: [], logp: -1, margin: 1, placed: false });
  feed(live, [{ start: 10, end: 12, text: song[3].text }], 0, 0, 25); // its words, sung at 10 s
  live.run();
  assert.equal(live.timed.has(3), false);
  assert.equal(live.tried.get(3)?.reason, 'order');
});

test("a timed line isn't cut short by a later line timed before it", () => {
  const lines = [{ start: 0, end: 2, text: 'a b' }, { start: 3, end: 5, text: 'c d' }];
  const timed = new Map([
    [0, { start: 10, end: 12, words: [{ start: 10, end: 11, from: 0, to: 1 }, { start: 11, end: 12, from: 2, to: 3 }] }],
    [1, { start: 5, end: 6, words: [{ start: 5, end: 6, from: 0, to: 3 }] }],
  ]);
  const out = displayLines(lines, timed, 0);
  assert.equal(out[0].end, 12);
});

test('until lines agree, a faint line far from the shift it was given is rejected; a clear one is kept', () => {
  // What is Love: a faint line matched 6 s off the saved shift, to the first lines' singing, and
  // became the shift for every line. (Made-up lines.)
  const song = [
    { start: 2, end: 6, text: 'Hold my hand and sing with me' },
    { start: 6, end: 10, text: 'My river and my roads, my sunshine' },
    { start: 10, end: 14, text: 'Under lanterns burning low' },
    { start: 14, end: 18, text: 'We ride along the silver shore' },
  ];
  const sungAt = (weak) => {
    const live = new LiveTiming(song);
    feed(live, [{ start: 12, end: 16, text: song[3].text }], 0, 0, 25, { weak: () => weak }); // d = −2
    live.run({ hintD: 5 });
    return live;
  };
  const faint = sungAt(true);
  assert.equal(faint.timed.has(3), false);
  assert.equal(faint.tried.get(3)?.reason, 'far');
  assert.ok(Math.abs(sungAt(false).timed.get(3)?.start - 12) < 0.5); // clear: may move it
  const near = new LiveTiming(song);
  feed(near, [{ start: 12, end: 16, text: song[3].text }], 0, 0, 25, { weak: () => true });
  near.run({ hintD: 0 }); // within 4 s of the hint
  assert.ok(Math.abs(near.timed.get(3)?.start - 12) < 0.5);
});

test('while nothing places the song, a clear line cut by the window end is timed for now, then in full', () => {
  // DINOSAUR: the first loud line ended 0.1 s too near the window's end and waited a window,
  // while the whispered lines before it went by unshown. (Made-up lines.)
  const song = [
    { start: 2, end: 6, text: 'Hold my hand and sing with me' },
    { start: 6, end: 10, text: 'My river and my roads, my sunshine' },
  ];
  const live = new LiveTiming(song);
  feed(live, song, 30, 20, 38.8); // window ends 38.8: line 1 (36–40 at +30) is cut
  live.run();
  const first = live.timed.get(1);
  assert.ok(first && Math.abs(first.start - 36) < 0.5, String(first?.start));
  feed(live, song, 30, 38.8, 45);
  live.run();
  const full = live.timed.get(1);
  assert.ok(full.margin > first.margin && Math.abs(full.start - 36) < 0.5);
  // once lines agree on the shift, a cut line waits as before
  const known = new LiveTiming(song);
  known.shifts = [30, 30, 30];
  feed(known, song, 30, 20, 38.8);
  known.run();
  assert.equal(known.timed.has(1), false);
  assert.equal(known.tried.get(1)?.reason, 'edge');
});

test('two faint lines in a row agreeing away from the shift given override it: the hint was wrong', () => {
  // The Boys: loudness locked 38 s off; lines heard faintly at their real shift were all turned
  // away one by one. (Made-up lines.)
  const song = [
    { start: 2, end: 6, text: 'Hold my hand and sing with me' },
    { start: 6, end: 10, text: 'My river and my roads, my sunshine' },
    { start: 10, end: 14, text: 'Under lanterns burning low' },
    { start: 14, end: 18, text: 'We ride along the silver shore' },
  ];
  const live = new LiveTiming(song);
  feed(live, song.slice(1, 3), 12, 10, 30, { weak: () => true }); // lines 1–2 sung faintly at +12
  live.run({ hintD: 0 });
  assert.ok(Math.abs(live.timed.get(1)?.start - 18) < 0.5, String(live.timed.get(1)?.start));
  assert.ok(Math.abs(live.timed.get(2)?.start - 22) < 0.5);
  assert.ok(Math.abs(live.shift - 12) < 0.5, String(live.shift));
});

test("transcribed lines are timed only within the stretch each was heard in, however clear elsewhere", () => {
  // The Boys, transcribed: a line was timed 5.3 s early, in the line before's singing. (Made-up lines.)
  const lines = [
    { start: 10, end: 16, text: 'Hold my hand and sing with me' },
    { start: 18, end: 22, text: 'We ride along the silver shore' },
  ];
  const sung = [{ start: 12, end: 16, text: lines[1].text }]; // line 1's words, clearly, in line 0's stretch
  const run = (inPlace) => {
    const live = new LiveTiming(lines, { inPlace });
    live.shifts = [0, 0, 0];
    feed(live, sung, 0, 0, 25);
    live.run();
    return live;
  };
  assert.ok(Math.abs(run(false).timed.get(1)?.start - 12) < 0.5, 'a clear line may move far (an edit)');
  const inPlace = run(true);
  assert.equal(inPlace.timed.has(1), false);
  assert.equal(inPlace.tried.get(1)?.reason, 'far');
});

test('after a jump back in the video, the newly heard singing is aligned, not the farthest point heard', () => {
  // made-up lines, sung at their lyric times (shift 0)
  const song = Array.from({ length: 8 }, (_, i) => ({
    start: 4 + i * 8, end: 10 + i * 8, text: ['Hold my hand and sing with me', 'Under lanterns burning low'][i % 2] + ` ${'abcdefgh'[i]}`,
  }));
  const live = new LiveTiming(song);
  live.shifts = [0, 0, 0];
  feed(live, song, 0, 40, 64); // played to 64 s
  live.run();
  assert.ok(!live.timed.has(1)); // lines 1 (12–18 s) not heard yet
  feed(live, song, 0, 6, 26); // jumped back to 6 s
  live.run();
  assert.ok(Math.abs(live.timed.get(1)?.start - 12) < 0.5, String(live.timed.get(1)?.start));
});

import { silentSpan } from '../src/lyrics/align/display.js';

test('a line heard all through with nobody singing is left out (not swept through the silence)', () => {
  // Just the Two of Us: the lyric file crams chorus lines into 10 s of a sax solo (made-up lines)
  const lines = [
    { start: 10, end: 13, text: 'sung here' },
    { start: 13, end: 13.3, text: 'crammed one' },
    { start: 13.3, end: 13.6, text: 'crammed two' },
    { start: 20, end: 23, text: 'sung again' },
  ];
  const sung = (t) => (t < 13 || t >= 20 ? 0.08 : 0.002);
  const level = (t) => (t <= 25 ? sung(t) : undefined); // heard up to 25 s
  const out = displayLines(lines, new Map(), 0, { level });
  assert.deepEqual(out.map((l) => !!l.skip), [false, true, true, false]);
  assert.equal(silentSpan(13, 13.3, (t) => (t < 13.2 ? 0.002 : undefined)), false); // not heard enough yet
  assert.equal(silentSpan(13, 16, (t) => (t < 15 ? 0.002 : 0.01)), false); // someone sings in it
});
