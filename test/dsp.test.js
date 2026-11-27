import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fft, demucsStft, demucsIstft, resample } from '../src/audio/ai/dsp.js';

const SEG = 343980;
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const rms = (a, from = 0, to = a.length) => {
  let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / (to - from));
};

test('fft round trip', () => {
  const n = 4096;
  const re = Float64Array.from({ length: n }, rand), im = Float64Array.from({ length: n }, rand);
  const re0 = re.slice(), im0 = im.slice();
  fft(re, im); fft(re, im, true);
  let err = 0;
  for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(re[i] - re0[i]), Math.abs(im[i] - im0[i]));
  assert.ok(err < 1e-9, `max err ${err}`);
});

test('demucsStft shape and peak', () => {
  const s = Float32Array.from({ length: SEG }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 44100));
  const spec = demucsStft(s, s);
  assert.equal(spec.length, 4 * 2048 * 336);
  const f = 168;
  let best = 0, bestBin = -1;
  for (let b = 0; b < 2048; b++) {
    const re = spec[b * 336 + f], im = spec[2048 * 336 + b * 336 + f];
    const m = re * re + im * im;
    if (m > best) { best = m; bestBin = b; }
  }
  assert.ok(Math.abs(bestBin - Math.round(1000 * 4096 / 44100)) <= 1, `peak at ${bestBin}`);
});

test('stft → istft round trip', () => {
  // The model format drops the Nyquist bin, so use noise with nothing there (2-tap average).
  const smooth = () => { const w = Float32Array.from({ length: SEG + 1 }, rand); return Float32Array.from({ length: SEG }, (_, i) => (w[i] + w[i + 1]) / 2); };
  const l = smooth(), r = smooth();
  const out = demucsIstft(demucsStft(l, r));
  assert.equal(out.left.length, SEG);
  for (const [a, b] of [[l, out.left], [r, out.right]]) {
    const diff = a.map((x, i) => x - b[i]);
    const e = rms(diff, 4096, SEG - 4096) / rms(a, 4096, SEG - 4096);
    assert.ok(e < 1e-3, `relative error ${e}`);
  }
});

test('resample round trip 48k → 44.1k → 48k', () => {
  const n48 = 374400;
  const x = Float32Array.from({ length: n48 }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 48000));
  const down = resample(x, 48000, 44100, SEG);
  assert.equal(down.length, SEG);
  const up = resample(down, 44100, 48000, n48);
  assert.equal(up.length, n48);
  const diff = x.map((v, i) => v - up[i]);
  const e = rms(diff, 64, n48 - 64) / rms(x, 64, n48 - 64);
  assert.ok(e < 0.01, `relative error ${e}`);
});
