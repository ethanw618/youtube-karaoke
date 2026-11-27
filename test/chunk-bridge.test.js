import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChunkBridge } from '../src/audio/chunk-bridge.js';
import { createEngine as createBuffered } from '../src/audio/engines/classic-buffered.js';
import { createEngine as createInline } from '../src/audio/engines/classic.js';

const BLOCK = 128;
const ramp = n => Float32Array.from({ length: n }, (_, i) => i + 1);

function runBridge({ chunkSize, latencySamples, total, deliver }) {
  const bridge = new ChunkBridge({ chunkSize, latencySamples });
  const inL = ramp(total), inR = ramp(total).map(x => -x);
  const outL = new Float32Array(total), outR = new Float32Array(total);
  for (let i = 0; i < total; i += BLOCK) {
    const chunk = bridge.pushInput(inL.subarray(i, i + BLOCK), inR.subarray(i, i + BLOCK));
    if (chunk && deliver) bridge.receiveOutput(chunk);
    bridge.pullOutput(outL.subarray(i, i + BLOCK), outR.subarray(i, i + BLOCK));
  }
  return { bridge, inL, inR, outL, outR };
}

test('identity engine delays by exactly latencySamples', () => {
  const total = 4096, latency = 512;
  const { inL, inR, outL, outR } = runBridge({ chunkSize: 256, latencySamples: latency, total, deliver: true });
  for (let i = 0; i < total; i++) {
    const want = i < latency ? 0 : inL[i - latency];
    assert.equal(outL[i], want, `L at ${i}`);
    assert.equal(outR[i], i < latency ? 0 : inR[i - latency], `R at ${i}`);
  }
});

test('late chunk → silence and underrun counted', () => {
  const { bridge, outL } = runBridge({ chunkSize: 256, latencySamples: 512, total: 2048, deliver: false });
  assert.ok(outL.every(x => x === 0));
  assert.ok(bridge.underruns > 0);
});

test('rejects latency < chunkSize', () => {
  assert.throws(() => new ChunkBridge({ chunkSize: 1024, latencySamples: 512 }));
});

test('pushInput returns copies, not views that get overwritten', () => {
  const bridge = new ChunkBridge({ chunkSize: 128, latencySamples: 128 });
  const a = bridge.pushInput(ramp(128), ramp(128));
  bridge.pushInput(new Float32Array(128), new Float32Array(128));
  assert.equal(a.left[5], 6);
});

test('buffered test engine matches inline classic', async () => {
  const SR = 48000;
  const buffered = createBuffered({ sampleRate: SR });
  assert.equal(buffered.chunkSize, 8192);
  assert.equal(buffered.latencySamples, SR);
  const n = buffered.chunkSize * 3;
  const l = Float32Array.from({ length: n }, (_, i) => Math.sin(i / 7));
  const r = Float32Array.from({ length: n }, (_, i) => Math.sin(i / 11));

  const inline = createInline({ sampleRate: SR });
  const wantL = new Float32Array(n), wantR = new Float32Array(n);
  for (let i = 0; i < n; i += BLOCK) {
    inline.process(l.subarray(i, i + BLOCK), r.subarray(i, i + BLOCK),
      wantL.subarray(i, i + BLOCK), wantR.subarray(i, i + BLOCK), { strength: 1 });
  }
  const gotL = [], gotR = [];
  for (let i = 0; i < n; i += buffered.chunkSize) {
    const out = await buffered.processChunk(
      { left: l.slice(i, i + buffered.chunkSize), right: r.slice(i, i + buffered.chunkSize) }, { strength: 1 });
    gotL.push(...out.left); gotR.push(...out.right);
  }
  assert.deepEqual(Float32Array.from(gotL), wantL);
  assert.deepEqual(Float32Array.from(gotR), wantR);
});

test('hold freezes push and pull', () => {
  const bridge = new ChunkBridge({ chunkSize: 256, latencySamples: 512 });
  const input = ramp(4096);
  const heard = [];
  let fed = 0;
  const step = (holdBlock) => {
    const outL = new Float32Array(BLOCK), outR = new Float32Array(BLOCK);
    if (holdBlock) {
      const c = bridge.pushInput(new Float32Array(BLOCK).fill(-1), new Float32Array(BLOCK).fill(-1));
      assert.equal(c, null);
      bridge.pullOutput(outL, outR);
      assert.ok(outL.every((x) => x === 0));
      return;
    }
    const c = bridge.pushInput(input.subarray(fed, fed + BLOCK), input.subarray(fed, fed + BLOCK));
    fed += BLOCK;
    if (c) bridge.receiveOutput(c, c.generation);
    bridge.pullOutput(outL, outR);
    heard.push(...outL);
  };
  for (let i = 0; i < 12; i++) step(false);
  bridge.setHold(true);
  for (let i = 0; i < 5; i++) step(true);
  bridge.setHold(false);
  for (let i = 0; i < 12; i++) step(false);
  for (let i = 0; i < heard.length; i++) assert.equal(heard[i], i < 512 ? 0 : input[i - 512], `at ${i}`);
});

test('flush drops stale output', () => {
  const bridge = new ChunkBridge({ chunkSize: 256, latencySamples: 512 });
  let chunk = null;
  for (let i = 0; i < 2; i++) chunk = bridge.pushInput(ramp(BLOCK), ramp(BLOCK)) || chunk;
  assert.ok(chunk);
  const gen = bridge.flush();
  assert.notEqual(gen, chunk.generation);
  bridge.receiveOutput(chunk, chunk.generation);
  const outL = new Float32Array(BLOCK), outR = new Float32Array(BLOCK);
  for (let i = 0; i < 6; i++) {
    bridge.pushInput(new Float32Array(BLOCK), new Float32Array(BLOCK));
    bridge.pullOutput(outL, outR);
    assert.ok(outL.every((x) => x === 0));
  }
});

test('pushInput reports inputStart and generation', () => {
  const bridge = new ChunkBridge({ chunkSize: 256, latencySamples: 512 });
  const starts = [];
  for (let i = 0; i < 4; i++) {
    const c = bridge.pushInput(ramp(BLOCK), ramp(BLOCK));
    if (c) starts.push(c.inputStart);
  }
  assert.deepEqual(starts, [0, 256]);
  bridge.flush();
  bridge.pushInput(ramp(BLOCK), ramp(BLOCK));
  assert.equal(bridge.pushInput(ramp(BLOCK), ramp(BLOCK)).inputStart, 0);
});

test('one late chunk counts as a single underrun, however many blocks it spans', () => {
  const bridge = new ChunkBridge({ chunkSize: 256, latencySamples: 512 });
  const outL = new Float32Array(BLOCK), outR = new Float32Array(BLOCK);
  const chunks = [];
  for (let i = 0; i < 12; i++) {
    const c = bridge.pushInput(ramp(BLOCK), ramp(BLOCK));
    if (c) chunks.push(c);
    if (i < 4 && chunks.length) bridge.receiveOutput(chunks.shift(), 0); // first chunks on time, then late
    bridge.pullOutput(outL, outR);
  }
  assert.equal(bridge.underruns, 1);
  for (const c of chunks) bridge.receiveOutput(c, c.generation); // late chunks arrive: playing again
  bridge.pushInput(ramp(BLOCK), ramp(BLOCK));
  bridge.pullOutput(outL, outR);
  assert.equal(bridge.underruns, 1);
});

test('a chunk carrying its vocals plays them at the voice level set now, not when it went in', () => {
  const bridge = new ChunkBridge({ chunkSize: 4, latencySamples: 4 });
  const c = bridge.pushInput(new Float32Array(4), new Float32Array(4));
  // processed with strength 1 (instrumental 1, vocals 0.5 removed)
  bridge.receiveOutput({ left: new Float32Array(4).fill(1), right: new Float32Array(4).fill(1),
    vocL: new Float32Array(4).fill(0.5), vocR: new Float32Array(4).fill(0.5), strength: 1 }, c.generation);
  const outL = new Float32Array(4), outR = new Float32Array(4);
  bridge.pullOutput(outL, outR, 1); // still priming
  bridge.pullOutput(outL, outR, 0.4); // 60% of the voice back
  assert.deepEqual([...outL].map((x) => Math.round(x * 1000) / 1000), [1.3, 1.3, 1.3, 1.3]);
  assert.equal(Math.round(outR[0] * 1000) / 1000, 1.3);
});
