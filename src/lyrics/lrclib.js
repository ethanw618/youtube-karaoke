// Minimal LRCLIB client (https://lrclib.net). Only song-title text is sent.

const BASE = 'https://lrclib.net/api';
const HEADERS = { 'Lrclib-Client': 'karaoke-overlay-prototype/0.1' };

async function getJson(url, fetchFn) {
  const res = await fetchFn(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`lrclib ${res.status}`);
  return res.json();
}

/** @returns {Promise<import('./pick.js').LrclibTrack[]>} */
export function searchLrclib(query, fetchFn = fetch) {
  return getJson(`${BASE}/search?q=${encodeURIComponent(query)}`, fetchFn);
}

/** @returns {Promise<import('./pick.js').LrclibTrack>} */
export function getLrclib(id, fetchFn = fetch) {
  return getJson(`${BASE}/get/${encodeURIComponent(id)}`, fetchFn);
}
