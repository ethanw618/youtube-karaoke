import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voicesFromPitch, PitchFrames, isDuet } from '../src/lyrics/voices.js';

test("a duet's lines split into the lower and the higher voice", () => {
  // his lines around 140–170 Hz, hers around 260–320 Hz; one line not heard yet
  const med = [150, 290, 165, 310, null, 140, 260];
  assert.deepEqual(voicesFromPitch(med), ['low', 'high', 'low', 'high', null, 'low', 'high']);
});

test('one singer going higher in the chorus is not two voices', () => {
  // a smooth spread from 150 to 300 Hz with no gap
  assert.deepEqual(voicesFromPitch([150, 170, 190, 210, 230, 250, 270, 300]), Array(8).fill(null));
});

test('too few lines heard, or one voice only on a single line: no labels yet', () => {
  assert.deepEqual(voicesFromPitch([150, 300, null]), [null, null, null]);
  assert.deepEqual(voicesFromPitch([150, 155, 160, 152, 300]), Array(5).fill(null));
});

test('the median pitch of a stretch, from 0.05 s frames (no-pitch frames left out)', () => {
  const p = new PitchFrames();
  p.add([200, 0, 210, 190, 205, 195, 200].map((hz, k) => ({ t: 10 + k * 0.05, hz })).concat([{ t: 12, hz: 400 }]));
  assert.equal(p.median(10, 11), 200);
  assert.equal(p.median(20, 21), null);
  assert.equal(p.heardUntil, 12);
});

test('a duet, by its credit or title', () => {
  assert.ok(isDuet('Jace Chan & Terence Lam', 'whatever'));
  assert.ok(isDuet('Someone', 'Song (Studio Live Duet)'));
  assert.ok(isDuet('A', 'A - Song (feat. B)'));
  assert.ok(!isDuet('Kenshi Yonezu', '米津玄師 - Lemon'));
});

import { assignVoices } from '../src/lyrics/voices.js';

test('voices change any time before a line is swept, and an unclear check keeps what was given', () => {
  const spans = [[10, 14], [14, 18], [30, 33], [38, 40]];
  // now 14.5: line 1 is being sung (keeps its colour), line 3 starts in 3.5 s and still changes;
  // line 0, sung already, keeps its voice too (the label of the line after depends on it: 十分愛,
  // a shown line's "男：" vanished as the line before, sung, got its voice)
  assert.deepEqual(assignVoices({ current: [null, 'low', null, 'low'], voice: ['high', 'high', 'low', 'high'], spans, now: 14.5 }),
    [null, 'low', 'low', 'high']);
  // nothing clear this time: labels given before stay
  assert.deepEqual(assignVoices({ current: ['high', 'low', 'low', 'high'], voice: [null, null, null, null], spans, now: 20 }),
    ['high', 'low', 'low', 'high']);
  // about to be swept (within 0.3 s): kept
  assert.deepEqual(assignVoices({ current: [null, null, 'low', null], voice: [null, null, 'high', null], spans, now: 29.8 }),
    [null, null, 'low', null]);
});

import { voicesFromLines } from '../src/lyrics/voices.js';

const toneOf = (sign, k) => Array.from({ length: 12 }, (_, j) => sign * (1 + 0.1 * j) + 0.3 * Math.sin(k * 7 + j * 3));
const solo = (f0, sign, k) => ({ f0, dip: 0.02, pitched: 0.7, tone: toneOf(sign, k) });

test('his lines, her lines, his high line by its tone, and lines they sing together', () => {
  const feats = [
    solo(140, 1, 0), solo(300, -1, 1), solo(150, 1, 2), solo(320, -1, 3), solo(160, 1, 4), solo(280, -1, 5),
    solo(350, -1, 11), solo(330, -1, 12),
    solo(235, 1, 6), // him, singing as high as her: his tone
    solo(240, -1, 7), // her, low: her tone
    solo(230, 0, 8), // tone unclear: by pitch (above the middle of the two voices)
    { f0: 90, dip: 0.08, pitched: 0.4, tone: toneOf(0, 9) }, // both at once, the same words
    { f0: 95, dip: 0.08, pitched: 0.4, tone: toneOf(1, 10) }, // both at once, a bracketed line
    null, // not heard yet
  ];
  const bracket = feats.map((_, i) => i === 12);
  const { voice } = voicesFromLines(feats, { bracket });
  assert.deepEqual(voice, ['low', 'high', 'low', 'high', 'low', 'high', 'high', 'high', 'low', 'high', 'high', 'both', 'low', null]);
});

test('a raspy voice alone is not two voices: rougher than the song itself usually is, it is', () => {
  // Die With A Smile: his voice alone has a dip of 0.06–0.07 and hers 0.045–0.06, both together 0.11
  const rough = (f0, sign, k, dip) => ({ ...solo(f0, sign, k), dip });
  const feats = [
    rough(180, 1, 0, 0.07), rough(330, -1, 1, 0.05), rough(190, 1, 2, 0.065), rough(340, -1, 3, 0.055),
    rough(175, 1, 4, 0.06), rough(320, -1, 5, 0.045), rough(185, 1, 6, 0.07), rough(350, -1, 7, 0.06),
    rough(200, 1, 8, 0.065), rough(310, -1, 9, 0.05),
    { f0: 250, dip: 0.11, pitched: 0.5, tone: toneOf(0, 10) }, // both at once
  ];
  const { voice } = voicesFromLines(feats);
  assert.deepEqual(voice, ['low', 'high', 'low', 'high', 'low', 'high', 'low', 'high', 'low', 'high', 'both']);
});

test("one voice alone isn't split into two by its registers: its lines get the first guess", () => {
  // I See The Light: she sings the first 1:20 alone; her lower and higher lines were 1.31–1.34
  // apart, two singers 1.40 (十分愛) to 2.07 (隔離)
  const feats = [280, 380, 290, 390, 300, 400].map((f, k) => solo(f, -1, k));
  assert.deepEqual(voicesFromLines(feats).voice, Array(6).fill('high'));
});

test('without two voices standing apart, or with too few lines, only the first guess', () => {
  const one = [140, 150, 145, 160, 155, 150].map((f, k) => solo(f, 1, k));
  assert.ok(voicesFromLines(one).voice.every((v) => v === 'low'));
  assert.ok(voicesFromLines([220, 240, 230, 250, 225, 245].map((f, k) => solo(f, 1, k))).voice.every((v) => v === null));
  // (too few lines: only the first guess, which leaves lines in between alone)
  assert.ok(voicesFromLines([solo(200, 1, 0), solo(220, -1, 1), null]).voice.every((v) => v === null));
});

test('a stretch: pitch, cleanness, how much of it has a pitch, and mean tone', () => {
  const p = new PitchFrames();
  const tone = Array(12).fill(0).map((_, j) => j);
  p.add([...Array(10)].map((_, k) => ({ t: 10 + k * 0.05, hz: k < 6 ? 200 : 0, dip: k < 6 ? 0.02 : 1, tone: k < 6 ? tone : null })));
  const f = p.features(10, 10.5);
  assert.equal(f.f0, 200);
  assert.equal(f.dip, 0.02);
  assert.equal(f.pitched, 0.6);
  assert.deepEqual(f.tone, tone);
  assert.equal(p.features(20, 21), null);
});

test("before enough lines are heard to learn the two voices, clearly low or high lines get a first guess", () => {
  // the first three lines of a duet: hers at 293 Hz, his at 171, one in between
  const { voice } = voicesFromLines([solo(293, -1, 0), solo(171, 1, 1), solo(240, 0, 2), null]);
  assert.deepEqual(voice, ['high', 'low', null, null]);
});

test("the two voices' typical pitches, once they're known", () => {
  const feats = [140, 300, 150, 320, 160, 280].map((f, k) => solo(f, f < 200 ? 1 : -1, k));
  const { centres } = voicesFromLines(feats);
  assert.ok(Math.abs(centres.low - 150) < 5 && Math.abs(centres.high - 300) < 10, JSON.stringify(centres));
  assert.equal(voicesFromLines([solo(293, -1, 0)]).centres, null);
});

import { otherVoiceRuns } from '../src/lyrics/voices.js';

test('where the other voice is heard: its pitch, or two voices at once, in runs', () => {
  const p = new PitchFrames();
  // her (300 Hz) from 10 s; him (150 Hz) joins 11–12 s; a 0.1 s blip of him at 13 s
  const fr = [];
  for (let t = 10; t < 14; t += 0.05) {
    const him = (t >= 11 && t < 12) || (t >= 13 && t < 13.1);
    fr.push({ t, hz: him ? 150 : 300, dip: 0.02 });
  }
  p.add(fr);
  const runs = otherVoiceRuns(p, 10, 14, { own: 300, other: 150 });
  assert.equal(runs.length, 1);
  assert.ok(Math.abs(runs[0][0] - 11) < 0.06 && Math.abs(runs[0][1] - 12) < 0.06, JSON.stringify(runs));
});

const withHarm = (f, lift, shr) => ({ ...f, lift, shr });
const pairs = [140, 300, 150, 320, 160, 280, 145, 310].map((f, k) => withHarm(solo(f, f < 200 ? 1 : -1, k), 0, -7));

test('both singing an octave apart: his overtones lifted, or energy between hers', () => {
  const feats = [...pairs,
    withHarm(solo(150, 1, 20), 0.9, -6), // her an octave above him: sounds like one clean voice
    withHarm(solo(300, -1, 21), 0, -4.2), // him an octave below her
    withHarm(solo(150, 1, 22), 0.1, -6), // him alone
    withHarm(solo(150, 1, 23), 0.9, -6), // a bracketed line: her part sung over his, not together
  ];
  const { voice } = voicesFromLines(feats, { bracket: [...pairs.map(() => false), false, false, false, true] });
  assert.deepEqual(voice.slice(pairs.length), ['both', 'both', 'low', 'low']);
});

// voice prints: his and hers point different ways; a line's print, near one or between
const printOf = (who, k) => Array.from({ length: 8 }, (_, j) => (who === 'him' ? (j < 4 ? 1 : 0.1) : who === 'her' ? (j < 4 ? 0.1 : 1) : 0.5) + 0.05 * Math.sin(k * 5 + j));

test('who sings, by voice print: him singing high, her singing low', () => {
  const feats = [...pairs.map((f, k) => ({ ...f, print: printOf(f.f0 < 200 ? 'him' : 'her', k) })),
    { ...withHarm(solo(290, 0, 30), 0, -7), print: printOf('him', 30) }, // his voice, at her pitch
    { ...withHarm(solo(170, 0, 31), 0, -7), print: printOf('her', 31) }, // hers, low
    { ...withHarm(solo(290, 0, 32), 0, -7), print: printOf('mid', 32) }, // print unclear: by pitch
  ];
  const { voice, print } = voicesFromLines(feats);
  assert.deepEqual(voice.slice(pairs.length), ['low', 'high', 'high']);
  assert.ok(print[pairs.length] < -0.1 && print[pairs.length + 1] > 0.1, JSON.stringify(print));
});

test('voice prints that sound alike are not used', () => {
  const feats = [...pairs.map((f, k) => ({ ...f, print: printOf('mid', k) })),
    { ...withHarm(solo(290, 0, 30), 0, -7), print: printOf('mid', 30) }];
  const { voice, print } = voicesFromLines(feats);
  assert.equal(voice.at(-1), 'high');
  assert.ok(print.every((p) => p === null));
});

test('a stretch: its overtones (median over its pitched frames)', () => {
  const p = new PitchFrames();
  p.add([...Array(10)].map((_, k) => ({ t: 10 + k * 0.05, hz: 200, dip: 0.02, lift: k < 6 ? 1 : 0, shr: -5 })));
  const f = p.features(10, 10.5);
  assert.equal(f.lift, 1);
  assert.equal(f.shr, -5);
  p.add([{ t: 20, hz: 200 }]);
  assert.equal(new PitchFrames().features(0, 1), null);
});

import { PrintWindows } from '../src/lyrics/voices.js';

test("a line's voice print: the windows within it, averaged", () => {
  const w = new PrintWindows();
  w.add([{ t: 10, emb: [1, 0] }, { t: 11, emb: [0, 1] }, { t: 12, emb: [1, 1] }, { t: 30, emb: [5, 5] }]);
  const m = w.mean(10, 13); // windows at 10 and 11 (2 s each) lie within; the one at 12 runs past
  assert.ok(Math.abs(m[0] - Math.SQRT1_2) < 1e-6 && Math.abs(m[1] - Math.SQRT1_2) < 1e-6, JSON.stringify(m));
  assert.equal(w.mean(15, 16), null);
  w.clear();
  assert.equal(w.mean(10, 13), null);
});

test("a short line's voice print: the windows mostly within it", () => {
  // I See The Light's lines last 1.5–2.5 s: no 2 s window lies wholly within most of them
  const w = new PrintWindows();
  w.add([{ t: 18, emb: [9, 0] }, { t: 19.5, emb: [1, 0] }, { t: 20, emb: [0, 1] }, { t: 21, emb: [0, 9] }]);
  const m = w.mean(20, 21.5); // 19.5 and 20 hear 1.5 s of it; 21 only 0.5 s, 18 none
  assert.ok(Math.abs(m[0] - Math.SQRT1_2) < 1e-6 && Math.abs(m[1] - Math.SQRT1_2) < 1e-6, JSON.stringify(m));
  assert.equal(w.mean(20, 21), null); // shorter than any window mostly within it
});

import { GENDER_DIR } from '../src/lyrics/gender-print.js';

test("before the two voices are known, a voice print that clearly sounds like a man's or a woman's is the guess", () => {
  // Die With A Smile: he sings the first verse alone at 240–415 Hz, in her range
  const man = GENDER_DIR.map((v) => -v), woman = GENDER_DIR;
  const { voice } = voicesFromLines([
    { ...solo(290, 0, 0), print: man }, { ...solo(240, 0, 1), print: man }, // his
    { ...solo(290, 0, 2), print: woman }, // hers
    solo(290, 0, 3), // no print: by pitch
  ]);
  assert.deepEqual(voice, ['low', 'low', 'high', 'high']);
});

test('before the two voices are known: an octave pair is still heard as both', () => {
  const { voice } = voicesFromLines([
    withHarm(solo(278, -1, 0), 0, -4.1), // her, him an octave below (十分愛 at 0:25)
    withHarm(solo(292, -1, 1), 0, -8.1), // her alone
    withHarm(solo(160, 1, 2), 1.2, -6), // him, her an octave above
  ]);
  assert.deepEqual(voice, ['both', 'high', 'both']); // (too few lines yet for the full method)
});

import { heardLine } from '../src/lyrics/voices.js';

test("a line is judged once most of it is heard (it's fixed when it appears, before it's sung)", () => {
  const p = new PitchFrames(), w = new PrintWindows();
  p.add([...Array(80)].map((_, k) => ({ t: 10 + k * 0.05, hz: 200, dip: 0.02 }))); // heard 10–14 s
  w.add([{ t: 10, emb: [1, 0] }]);
  assert.equal(heardLine(p, w, 10, 14).f0, 200); // all heard
  const part = heardLine(p, w, 10, 16); // 4 of its 6 s heard: enough
  assert.equal(part.f0, 200);
  assert.deepEqual(part.print, [1, 0]);
  assert.equal(heardLine(p, w, 10, 18), null); // half: not yet
  assert.equal(heardLine(p, w, 13, 15), null); // 1 s of it: not yet
});

test("a voice print overrules a pitch well inside the other voice's range only when it's clear", () => {
  const mix = (w, k) => printOf('him', k).map((v, j) => w * v + (1 - w) * printOf('her', k)[j]);
  const feats = [...pairs.map((f, k) => ({ ...f, print: printOf(f.f0 < 200 ? 'him' : 'her', k) })),
    { ...withHarm(solo(295, 0, 40), 0, -7), print: mix(0.65, 40) }, // at her pitch, sounding a bit like him
    { ...withHarm(solo(295, 0, 41), 0, -7), print: printOf('him', 41) }, // at her pitch, clearly him
    { ...withHarm(solo(225, 0, 42), 0, -7), print: mix(0.65, 42) }, // between the two: a bit like him is enough
  ];
  const { voice, print } = voicesFromLines(feats);
  const n = pairs.length;
  assert.ok(print[n] < -0.1 && print[n] > -0.4, `the unclear one: ${print[n]}`);
  assert.deepEqual(voice.slice(n), ['high', 'low', 'low']);
});

// a voice print whose male→female score (gender-print.js) is `score`
const scored = (score, k) => {
  const n = Math.hypot(...GENDER_DIR), u = GENDER_DIR.map((v) => v / n);
  const e = u.map((_, j) => (j === k % u.length ? 1 : 0)), d = e.reduce((s, v, j) => s + v * u[j], 0);
  const w0 = e.map((v, j) => v - d * u[j]), wn = Math.hypot(...w0), w = w0.map((v) => v / wn);
  const c = (score + GENDER_MID) / n, s = Math.sqrt(1 - c * c);
  return u.map((v, j) => c * v + s * w[j]);
};
import { GENDER_MID } from '../src/lyrics/gender-print.js';

test("a duet's two singers, by which of them sounds more like a woman, whatever their pitch", () => {
  // APT.: Rosé and Bruno Mars both sing at 296–391 Hz, and her prints score near a man's (0.00
  // against his −0.09): the woman is the one who sounds more like one
  const him = (f0, k) => ({ ...withHarm(solo(f0, 0, k), 0, -7), print: scored(-0.12, k) });
  const her = (f0, k) => ({ ...withHarm(solo(f0, 0, k), 0, -7), print: scored(-0.01, k) });
  const feats = [him(300, 0), her(145, 1), him(150, 2), her(320, 3), him(310, 4), her(155, 5), him(140, 6), her(300, 7)];
  assert.deepEqual(voicesFromLines(feats).voice, ['low', 'high', 'low', 'high', 'low', 'high', 'low', 'high']);
});

test("a rough line that sounds as much like her as her own lines is hers alone, not both", () => {
  // APT.: Rosé's half-spoken chant reads rough and barely pitched, as two voices at once do; but
  // both together sound like the man (a mix's print leans his way)
  const him = (f0, k) => ({ ...withHarm(solo(f0, 0, k), 0, -7), print: scored(-0.12, k) });
  const her = (f0, k) => ({ ...withHarm(solo(f0, 0, k), 0, -7), print: scored(-0.01, k) });
  const rough = (score, k) => ({ ...withHarm(solo(240, 0, k), 0, -7), dip: 0.12, pitched: 0.22, print: scored(score, k) });
  const feats = [him(150, 0), her(300, 1), him(160, 2), her(320, 3), him(145, 4), her(310, 5), rough(0, 6), rough(-0.08, 7)];
  assert.deepEqual(voicesFromLines(feats).voice.slice(6), ['high', 'both']);
});

test("a voice's own breath between its harmonics isn't another voice an octave below", () => {
  // shr −4.5 and up with him an octave below her (十分愛: −4.2); a breathy voice alone, −5 to −4.6
  const feats = [...pairs, withHarm(solo(300, -1, 40), 0, -4.8), withHarm(solo(300, -1, 41), 0, -4.2)];
  assert.deepEqual(voicesFromLines(feats).voice.slice(8), ['high', 'both']);
});
