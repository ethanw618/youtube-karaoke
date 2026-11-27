// Downloads the AI model once, with progress, and keeps it in the Cache Storage API.
// A download is cached only after it completed in full, so an interrupted one is never reused.

const CACHE_NAME = 'karaoke-models-v1';

/**
 * @param {string} url
 * @param {{ onProgress?: (fraction: number) => void, cache?: Cache, fetchFn?: typeof fetch }} [opts]
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchModel(url, { onProgress = () => {}, cache, fetchFn = fetch } = {}) {
  cache = cache || await caches.open(CACHE_NAME);
  const hit = await cache.match(url);
  if (hit) {
    onProgress(1);
    return hit.arrayBuffer();
  }

  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (total) onProgress(Math.min(0.999, loaded / total));
  }
  if (total && loaded !== total) throw new Error('model download incomplete');

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const p of parts) { bytes.set(p, offset); offset += p.length; }
  await cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
  onProgress(1);
  return bytes.buffer;
}
