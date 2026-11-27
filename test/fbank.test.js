import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fbank, BANDS } from '../src/audio/ai/fbank.js';

const SR = 16000;
const tone = (hz, sec, from = 0) => Float32Array.from({ length: Math.round(sec * SR) }, (_, i) => (i >= from * SR ? 0.3 * Math.sin((2 * Math.PI * hz * i) / SR) : 0));

test('80 bands every 10 ms, 25 ms frames', () => {
  const f = fbank(tone(1000, 1));
  assert.equal(BANDS, 80);
  assert.equal(f.T, 98); // (16000 − 400) / 160 + 1
  assert.equal(f.data.length, 98 * 80);
  assert.equal(fbank(new Float32Array(100)), null);
});

test('a tone lights its own band; the mean over time is taken out', () => {
  const f = fbank(tone(1000, 2, 1)); // silent, then 1 kHz
  const at = (t, b) => f.data[t * BANDS + b];
  const late = Array.from({ length: BANDS }, (_, b) => at(f.T - 5, b));
  const peak = late.indexOf(Math.max(...late));
  // 1 kHz is mel 1000; bands of (mel 8 kHz − mel 20 Hz) / 81 ≈ 34.7 from mel 31.6: band ≈ 27
  assert.ok(peak >= 26 && peak <= 28, `peak band ${peak}`);
  assert.ok(at(f.T - 5, peak) > at(5, peak), 'louder once the tone starts');
  for (const b of [0, peak, 79]) {
    let s = 0; for (let t = 0; t < f.T; t++) s += at(t, b);
    assert.ok(Math.abs(s / f.T) < 1e-3, `band ${b} mean ${s / f.T}`);
  }
});
