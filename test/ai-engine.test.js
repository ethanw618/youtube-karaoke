import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/audio/engines/ai.js';

const SR = 48000;

// Warm-up runs twice (the first run includes GPU shader compilation); the 2nd run is timed.
function deps({ warmupMs, firstRunMs = warmupMs * 3, separate }) {
  const times = [firstRunMs, firstRunMs + warmupMs]; // read around the 2nd run only
  return {
    loadOrt: async () => ({}),
    fetchModel: async (_url, { onProgress }) => { onProgress(0.5); onProgress(1); return new ArrayBuffer(8); },
    createSeparator: async () => ({ separate }),
    now: () => times.shift() ?? 0,
  };
}
const half = async (l, r) => ({ left: l.map((x) => x / 2), right: r.map((x) => x / 2) });

test('extra look-ahead for lyrics timing adds to the latency', async () => {
  const e = await createEngine({ sampleRate: SR, extraLatencySec: 6, deps: deps({ warmupMs: 300, separate: half }) });
  assert.equal(e.latencySamples, 280800 + 2 * 48000 + 6 * 48000);
});

test('ai engine latency from warm-up', async () => {
  const progress = [];
  const e = await createEngine({ sampleRate: SR, onProgress: (p) => progress.push(p), deps: deps({ warmupMs: 1500, separate: half }) });
  assert.equal(e.chunkSize, 280800);
  assert.equal(e.outputDelaySamples, 93600);
  assert.equal(e.latencySamples, 280800 + 3 * 48000);
  assert.equal(e.warmupSeconds, 1.5);
  assert.ok(progress.some((p) => p.phase === 'download' && p.fraction === 1));
  assert.ok(progress.some((p) => p.phase === 'init'));
});

test('ai engine uses at least 2 s of compute margin', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 300, separate: half }) });
  assert.equal(e.latencySamples, 280800 + 2 * 48000);
});

test('ai engine too slow', async () => {
  await assert.rejects(createEngine({ sampleRate: SR, deps: deps({ warmupMs: 5000, separate: half }) }), /too slow/);
});

test('ai engine instrumental = mix − strength·vocals', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const n = e.chunkSize;
  const ramp = (k) => Float32Array.from({ length: n }, (_, i) => Math.sin((k * n + i) / 50));
  const outs = new Float32Array(3 * n);
  for (let k = 0; k < 3; k++) {
    const x = ramp(k);
    const out = await e.processChunk({ left: x, right: x.slice() }, { strength: 1 });
    assert.equal(out.envelope.frameSec, 0.05);
    assert.equal(out.envelope.values.length, n / 2400);
    outs.set(out.left, k * n);
  }
  const input = Float32Array.from({ length: 3 * n }, (_, i) => Math.sin(i / 50));
  for (let i = 0; i < 3 * n; i += 997) {
    const want = i < 93600 ? 0 : input[i - 93600] / 2;
    assert.ok(Math.abs(outs[i] - want) < 1e-3, `at ${i}: ${outs[i]} vs ${want}`);
  }
});

test('ai engine strength 0 leaves the (delayed) mix untouched', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const x = Float32Array.from({ length: e.chunkSize }, (_, i) => Math.sin(i / 30));
  await e.processChunk({ left: x, right: x }, { strength: 0 });
  const out = await e.processChunk({ left: x, right: x }, { strength: 0 });
  assert.ok(Math.abs(out.left[93600] - x[0]) < 1e-6);
});

test('slow first warm-up (shader compile) does not count', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 900, firstRunMs: 6000, separate: half }) });
  assert.equal(e.warmupSeconds, 0.9);
  assert.equal(e.latencySamples, 280800 + 2 * 48000);
});

test('reset() forgets the previous audio (no stale overlap after a flush)', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const loud = new Float32Array(e.chunkSize).fill(0.8);
  await e.processChunk({ left: loud, right: loud }, { strength: 0 });
  e.reset();
  const silent = new Float32Array(e.chunkSize);
  const out = await e.processChunk({ left: silent, right: silent }, { strength: 0 });
  assert.ok(out.left.every((x) => x === 0), 'old audio leaked after reset');
});

test('speech is returned only for voiced chunks (mono, engine rate, with the sung span)', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const n = e.chunkSize;
  const loud = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 20));
  await e.processChunk({ left: loud, right: loud }, { strength: 1 }); // prime the overlap
  const voiced = await e.processChunk({ left: loud, right: loud }, { strength: 1 });
  assert.ok(voiced.speech instanceof Float32Array);
  // mono at the engine rate: resampling for Whisper happens in the transcriber, off the audio path
  assert.equal(voiced.speech.length, n);
  assert.equal(voiced.speechRate, SR);
  assert.ok(Math.abs(voiced.speechSpan.from) < 1e-9 && Math.abs(voiced.speechSpan.to - n / SR) < 1e-9, JSON.stringify(voiced.speechSpan));
  e.reset();
  const quiet = new Float32Array(n);
  const silent = await e.processChunk({ left: quiet, right: quiet }, { strength: 1 });
  assert.equal(silent.speech, null);
});

test('speechSpan covers only the sung part of the chunk', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const n = e.chunkSize;
  // sing only the last 2 s of the stride (the output is delayed by the overlap: prime first)
  const x = Float32Array.from({ length: n }, (_, i) => (i >= n - 2 * SR ? 0.5 * Math.sin(i / 20) : 0));
  await e.processChunk({ left: x, right: x }, { strength: 1 });
  const out = await e.processChunk({ left: new Float32Array(n), right: new Float32Array(n) }, { strength: 1 });
  // the sung 2 s land at output [n − 2 s + overlap … n + overlap) → in this output chunk from (n − 2 s − (n − overlap))
  const from = (93600 - 2 * SR) / SR, to = 93600 / SR;
  assert.ok(out.speech, 'voiced enough');
  assert.ok(Math.abs(out.speechSpan.from - from) <= 0.06 && Math.abs(out.speechSpan.to - to) <= 0.06, JSON.stringify(out.speechSpan));
});

test('a little singing (0.3 s or more) still returns the vocals, with how much was voiced', async () => {
  const e = await createEngine({ sampleRate: SR, deps: deps({ warmupMs: 1000, separate: half }) });
  const n = e.chunkSize;
  const x = Float32Array.from({ length: n }, (_, i) => (i >= n - 0.6 * SR ? 0.5 * Math.sin(i / 20) : 0));
  await e.processChunk({ left: x, right: x }, { strength: 1 });
  const out = await e.processChunk({ left: new Float32Array(n), right: new Float32Array(n) }, { strength: 1 });
  assert.ok(out.speech, 'returned for timing');
  assert.ok(Math.abs(out.speechVoicedSec - 0.6) <= 0.11, `voiced ${out.speechVoicedSec}`);
});
