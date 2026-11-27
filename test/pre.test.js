import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { encodePcm16, decodePcm16 } from '../src/shared/pcm.js';

test('16-bit PCM in base64: there and back', () => {
  const x = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2, 0.123]);
  const y = decodePcm16(encodePcm16(x));
  const want = [0, 0.5, -0.5, 1, -1, 1, -1, 0.123];
  want.forEach((w, i) => assert.ok(Math.abs(y[i] - w) < 1e-4, `${i}: ${y[i]}`));
});

/** engine-worker.js run here: messages to it, and what it says back. */
async function startWorker() {
  const said = [];
  const waiters = [];
  globalThis.self = {
    postMessage(m) { said.push(m); waiters.splice(0).forEach((w) => w()); },
    onmessage: null,
  };
  await import(`../src/audio/engine-worker.js?${Math.random()}`);
  const worker = globalThis.self;
  const until = async (pred) => {
    for (let i = 0; i < 200; i++) {
      const m = said.find(pred);
      if (m) return m;
      await new Promise((r) => { waiters.push(r); setTimeout(r, 10); });
    }
    throw new Error('worker never said it');
  };
  worker.onmessage({ data: { type: 'init', module: new URL('./fixtures/fake-pre-engine.mjs', import.meta.url).href, sampleRate: 1000 } });
  await until((m) => m.type === 'ready');
  return { worker, said, until };
}

test("a queued song's start is separated between live chunks, then prefills the worklet", async (t) => {
  const { worker, said, until } = await startWorker();
  const ch = new MessageChannel();
  t.after(() => { ch.port1.close(); ch.port2.close(); }); // a failure mustn't leave the test hanging
  const toWorklet = [];
  ch.port2.on('message', (m) => toWorklet.push(m));
  worker.onmessage({ data: { type: 'connect' }, ports: [ch.port1] });

  // the next song's first 1.5 s (made up): sample i is (i + 1) / 2000
  const n = 1500;
  const song = Float32Array.from({ length: n }, (_, i) => (i + 1) / 2000);
  worker.onmessage({ data: { type: 'pre', id: 'aaaaaaaaaaa', left: song, right: song.map((x) => -x), rate: 1000 } });
  const ask = (msg) => worker.onmessage({ data: msg });
  ask({ type: 'pre-status', id: 'aaaaaaaaaaa', reqId: 1 });
  assert.equal((await until((m) => m.reqId === 1)).ready, false);

  // live chunks (the song playing now): each lets one segment of the queued start through
  for (let k = 0; k < 8; k++) {
    ch.port2.postMessage({ type: 'chunk', left: new Float32Array(300), right: new Float32Array(300), params: {}, generation: 1, inputStart: k * 300 });
  }
  await new Promise((r) => setTimeout(r, 100));
  ask({ type: 'pre-status', id: 'aaaaaaaaaaa', reqId: 2 });
  assert.equal((await until((m) => m.reqId === 2)).ready, true);

  // the skip: the worklet gets the separated start, then says it has it
  ask({ type: 'prefill', id: 'aaaaaaaaaaa', reqId: 3 });
  await new Promise((r) => setTimeout(r, 50));
  const pf = toWorklet.find((m) => m.type === 'prefill');
  assert.ok(pf, 'prefill sent to the worklet');
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(pf.left[i] - song[i] / 2) < 1e-6, `left at ${i}: ${pf.left[i]}`); // mix − vocals
    assert.ok(Math.abs(pf.vocL[i] - song[i] / 2) < 1e-6, `vocals at ${i}`);
  }
  assert.equal(pf.fadeAt, 500 + 100 + 500); // after the look-ahead (latency + the engine's delay)
  assert.equal(pf.reqId, 3);
  ch.port2.postMessage({ type: 'prefilled', reqId: 99 }); // another request's: not this one's answer
  ch.port2.postMessage({ type: 'prefilled', reqId: pf.reqId });
  const done = await until((m) => m.reqId === 3);
  assert.equal(done.ok, true);
  assert.equal(done.startSec, 0.6); // where the song's hidden copy carries on from
  // and the lyrics timing hears that start, placed by its time in the song (the live chunks carry
  // on from 0.6 s): chunks from 0, 0.3 s
  const heard = (type) => said.filter((m) => m.type === type && m.songId === 'aaaaaaaaaaa');
  assert.deepEqual(heard('envelope').map((m) => m.contentT0), [0, 0.3]);
  assert.deepEqual(heard('speech').map((m) => [m.contentT0, m.audio.length]), [[0, 300], [0.3, 300]]);
  assert.ok(Math.abs(heard('envelope')[0].values[1] - (150.5 / 2000) / 2) < 1e-6); // vocals 100–199: song / 2, mean

  // a song never captured: no prefill
  ask({ type: 'prefill', id: 'bbbbbbbbbbb', reqId: 4 });
  assert.equal((await until((m) => m.reqId === 4)).ok, false);
  ch.port1.close(); ch.port2.close();
});
