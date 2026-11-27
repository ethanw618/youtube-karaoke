import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/audio/engines/classic.js';

const SR = 48000;
const N = SR; // 1 s

function tone(freq, n = N) {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = 0.5 * Math.sin(2 * Math.PI * freq * i / SR);
  return a;
}
const neg = a => a.map(x => -x);
function rmsTail(a) {
  let s = 0; const start = a.length >> 1;
  for (let i = start; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s / (a.length - start));
}
function run(l, r, strength = 1, block = l.length) {
  const eng = createEngine({ sampleRate: SR });
  const outL = new Float32Array(l.length), outR = new Float32Array(l.length);
  for (let i = 0; i < l.length; i += block) {
    const end = Math.min(i + block, l.length);
    eng.process(l.subarray(i, end), r.subarray(i, end), outL.subarray(i, end), outR.subarray(i, end), { strength });
  }
  return [outL, outR];
}

test('latencySamples is 0', () => {
  assert.equal(createEngine({ sampleRate: SR }).latencySamples, 0);
});

test('removes centered 1 kHz tone', () => {
  const s = tone(1000);
  const [l, r] = run(s, s);
  assert.ok(rmsTail(l) < 0.05 * rmsTail(s), `L ${rmsTail(l)}`);
  assert.ok(rmsTail(r) < 0.05 * rmsTail(s), `R ${rmsTail(r)}`);
});

test('keeps side-panned 1 kHz tone', () => {
  const s = tone(1000);
  const [l, r] = run(s, neg(s));
  assert.ok(rmsTail(l) > 0.9 * rmsTail(s), `L ${rmsTail(l)}`);
  assert.ok(rmsTail(r) > 0.9 * rmsTail(s), `R ${rmsTail(r)}`);
});

test('keeps centered 60 Hz bass', () => {
  const s = tone(60);
  const [l, r] = run(s, s);
  assert.ok(rmsTail(l) > 0.8 * rmsTail(s), `L ${rmsTail(l)}`);
  assert.ok(rmsTail(r) > 0.8 * rmsTail(s), `R ${rmsTail(r)}`);
});

test('strength 0 is exact passthrough', () => {
  const a = tone(440), b = tone(770);
  const [l, r] = run(a, b, 0);
  assert.deepEqual(l, a);
  assert.deepEqual(r, b);
});

test('processes in 128-sample blocks the same as one block', () => {
  const a = tone(440), b = tone(1300);
  const [l1, r1] = run(a, b, 1);
  const [l2, r2] = run(a, b, 1, 128);
  assert.deepEqual(l2, l1);
  assert.deepEqual(r2, r1);
});

for (const f of [100, 150, 200]) {
  test(`keeps side-panned ${f} Hz tone (no crossover notch)`, () => {
    const s = tone(f);
    const [l, r] = run(s, neg(s));
    assert.ok(rmsTail(l) > 0.95 * rmsTail(s), `L ${rmsTail(l) / rmsTail(s)}`);
    assert.ok(rmsTail(r) > 0.95 * rmsTail(s), `R ${rmsTail(r) / rmsTail(s)}`);
  });
}
