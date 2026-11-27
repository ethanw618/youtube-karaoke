import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchModel } from '../src/audio/ai/model-store.js';

function fakeCache() {
  const map = new Map();
  let puts = 0;
  return {
    map,
    get puts() { return puts; },
    async match(url) { return map.has(url) ? new Response(map.get(url)) : undefined; },
    async put(url, res) { puts++; map.set(url, new Uint8Array(await res.arrayBuffer())); },
  };
}

function fakeFetch(chunks, { failAfter = Infinity } = {}) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  let calls = 0;
  const fn = async () => {
    calls++;
    let i = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (i >= failAfter) { controller.error(new Error('network dropped')); return; }
        if (i < chunks.length) controller.enqueue(chunks[i++]);
        else controller.close();
      },
    });
    return { ok: true, status: 200, headers: new Headers({ 'content-length': String(total) }), body };
  };
  return { fn, get calls() { return calls; } };
}

const URL_ = 'https://example.test/model.onnx';
const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6]), new Uint8Array([7, 8, 9])];

test('fetchModel reports progress and caches', async () => {
  const cache = fakeCache();
  const f = fakeFetch(chunks);
  const progress = [];
  const buf = await fetchModel(URL_, { onProgress: (p) => progress.push(p), cache, fetchFn: f.fn });
  assert.deepEqual([...new Uint8Array(buf)], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] >= progress[i - 1]);
  assert.equal(progress[progress.length - 1], 1);
  assert.equal(cache.puts, 1);

  const again = await fetchModel(URL_, { onProgress: () => {}, cache, fetchFn: f.fn });
  assert.equal(f.calls, 1);
  assert.deepEqual([...new Uint8Array(again)], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('fetchModel: a failed download is not cached', async () => {
  const cache = fakeCache();
  const f = fakeFetch(chunks, { failAfter: 2 });
  await assert.rejects(fetchModel(URL_, { onProgress: () => {}, cache, fetchFn: f.fn }), /network dropped/);
  assert.equal(cache.puts, 0);
});

test('fetchModel: HTTP errors reject', async () => {
  const cache = fakeCache();
  const fn = async () => ({ ok: false, status: 404, headers: new Headers(), body: null });
  await assert.rejects(fetchModel(URL_, { onProgress: () => {}, cache, fetchFn: fn }), /404/);
});
