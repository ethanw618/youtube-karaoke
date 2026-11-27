import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OverlapSegmenter } from '../src/audio/ai/segmenter.js';
import { rmsEnvelope } from '../src/audio/ai/envelope.js';

const SEG = 400, OV = 100;
const ramp = (n) => Float32Array.from({ length: n }, (_, i) => i + 1);

async function run(separate, strides = 10) {
  const seg = new OverlapSegmenter({ segmentSize: SEG, overlap: OV, separate });
  assert.equal(seg.stride, 300);
  assert.equal(seg.outputDelaySamples, OV);
  const input = ramp(seg.stride * strides);
  const out = { mixL: [], vocL: [], vocR: [] };
  for (let k = 0; k < strides; k++) {
    const part = input.subarray(k * seg.stride, (k + 1) * seg.stride);
    const r = await seg.processStride(part, part.map((x) => -x));
    out.mixL.push(...r.mixL); out.vocL.push(...r.vocL); out.vocR.push(...r.vocR);
  }
  return { input, out };
}

const delayed = (input, i) => (i < OV ? 0 : input[i - OV]);

test('identity separate → output = input delayed by overlap', async () => {
  const { input, out } = await run(async (l, r) => ({ left: l.slice(), right: r.slice() }));
  for (let i = 0; i < input.length; i++) {
    assert.equal(out.mixL[i], delayed(input, i), `mix at ${i}`);
    assert.ok(Math.abs(out.vocL[i] - delayed(input, i)) < 1e-3, `voc at ${i}: ${out.vocL[i]}`);
    assert.ok(Math.abs(out.vocR[i] + delayed(input, i)) < 1e-3, `vocR at ${i}`);
  }
});

test('half separate → vocals = 0.5 × delayed input (crossfade sums to 1)', async () => {
  const { input, out } = await run(async (l, r) => ({ left: l.map((x) => x / 2), right: r.map((x) => x / 2) }));
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(out.vocL[i] - delayed(input, i) / 2) < 1e-3, `at ${i}`);
  }
});

test('segments are called with overlap context', async () => {
  const calls = [];
  await run(async (l, r) => { calls.push(l.slice()); return { left: l.slice(), right: r.slice() }; }, 3);
  assert.equal(calls[0].length, SEG);
  assert.deepEqual([...calls[0].subarray(0, OV)], new Array(OV).fill(0));
  // 2nd segment starts with the last 100 samples of stride 1 (inputs 201..300)
  assert.deepEqual([...calls[1].subarray(0, OV)], Array.from({ length: OV }, (_, i) => 201 + i));
});

test('rmsEnvelope', () => {
  const half = new Float32Array(1000).fill(0.5);
  const env = rmsEnvelope(half, half, 300);
  assert.equal(env.length, 3);
  for (const v of env) assert.ok(Math.abs(v - 0.5) < 1e-6);
});
