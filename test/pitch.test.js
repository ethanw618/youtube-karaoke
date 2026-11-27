import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pitchEnvelope } from '../src/audio/ai/pitch.js';

const RATE = 48000, FRAME = 2400; // 0.05 s frames
/** A voice-like tone: f0 with harmonics falling off, `sec` long. */
function voice(f0, sec, amp = 0.2) {
  const n = Math.round(sec * RATE), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin((2 * Math.PI * f0 * h * i) / RATE) / h;
    out[i] = amp * v;
  }
  return out;
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

test('the pitch of a low and a high voice, frame by frame', () => {
  for (const f0 of [110, 150, 260, 440]) {
    const x = voice(f0, 1);
    const p = pitchEnvelope(x, x, FRAME, RATE);
    assert.equal(p.length, 20);
    const m = median([...p]);
    assert.ok(Math.abs(m - f0) / f0 < 0.03, `${f0} Hz heard as ${m}`);
  }
});

test('silence and noise have no pitch', () => {
  const quiet = new Float32Array(RATE);
  assert.ok([...pitchEnvelope(quiet, quiet, FRAME, RATE)].every((v) => v === 0));
  let seed = 1;
  const noise = Float32Array.from({ length: RATE }, () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.4; });
  const p = [...pitchEnvelope(noise, noise, FRAME, RATE)];
  assert.ok(p.filter((v) => v > 0).length <= 2, JSON.stringify(p));
});

import { voiceFrames } from '../src/audio/ai/pitch.js';

test('per frame: pitch, how cleanly periodic the voice is, and its tone colour', () => {
  const x = voice(200, 1);
  const v = voiceFrames(x, x, FRAME, RATE);
  assert.equal(v.pitch.length, 20);
  assert.equal(v.dip.length, 20);
  assert.equal(v.tone.length, 20 * 12);
  const k = 5;
  assert.ok(v.pitch[k] > 0 && v.dip[k] < 0.05, `a clean tone: dip ${v.dip[k]}`);
  assert.ok(v.tone.slice(k * 12, k * 12 + 12).some((c) => c !== 0));
  // two voices at once are less cleanly periodic than one
  const y = voice(200, 1), z = voice(311.1, 1); // not a whole-number ratio, as real voices never are
  const both = y.map((s, i) => s + z[i]);
  const w = voiceFrames(both, both, FRAME, RATE);
  // unclean: a frame with no pitch at all counts as 1
  const unclean = (f) => median([...f.pitch].map((p, i) => (p > 0 ? f.dip[i] : 1)));
  assert.ok(unclean(w) > unclean(v) + 0.02, `two voices ${unclean(w)} vs one ${unclean(v)}`);
  // a different tone colour (brighter: stronger high harmonics) reads differently
  const bright = Float32Array.from(x, (s, i) => s + 0.2 * Math.sin((2 * Math.PI * 200 * 12 * i) / RATE));
  const b = voiceFrames(bright, bright, FRAME, RATE);
  const dist = Math.hypot(...v.tone.slice(k * 12, k * 12 + 12).map((c, j) => c - b.tone[k * 12 + j]));
  assert.ok(dist > 1, `tone distance ${dist}`);
});

test('two voices an octave apart (one a little off, as singers are) show in the overtones', () => {
  const med = (f, key) => median([...f.pitch].map((p, i) => (p > 0 ? f[key][i] : NaN)).filter((x) => !Number.isNaN(x)));
  const mix = (...vs) => vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0));
  // him alone, and her an octave above him: every second overtone of his is lifted
  const him = voice(150, 1), withHer = mix(him, voice(301, 1, 0.15));
  const a = voiceFrames(him, him, FRAME, RATE), b = voiceFrames(withHer, withHer, FRAME, RATE);
  assert.equal(a.lift.length, 20);
  assert.ok(med(a, 'lift') < 0.2, `him alone: lift ${med(a, 'lift')}`);
  assert.ok(med(b, 'lift') >= 0.45, `with her an octave up: lift ${med(b, 'lift')}`);
  // her alone, and him an octave below her, quieter: energy between her overtones
  const her = voice(300, 1), withHim = mix(her, voice(149.6, 1, 0.07));
  const c = voiceFrames(her, her, FRAME, RATE), d = voiceFrames(withHim, withHim, FRAME, RATE);
  assert.ok(med(c, 'shr') < -6, `her alone: shr ${med(c, 'shr')}`);
  assert.ok(med(d, 'shr') > med(c, 'shr') + 1 || med(d, 'lift') >= 0.45, `with him below: shr ${med(d, 'shr')}, lift ${med(d, 'lift')}, f0 ${median([...d.pitch])}`);
});
