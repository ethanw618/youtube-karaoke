// YouTube search for the phone page: the companion server reads YouTube's own results page (the
// data it's built from) and keeps the plain videos. No API key; nothing but the search goes out.

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAX_RESULTS = 15;

const text = (t) => (t?.simpleText ?? (t?.runs || []).map((r) => r.text).join('')) || '';

/**
 * The videos in a results page's data (ytInitialData), in order, without live streams (they
 * never end), Shorts, playlists or ads. @returns {Array<{ id, title, channel, length }>}
 */
export function searchResults(data) {
  const out = [];
  const seen = new Set();
  (function walk(o) {
    if (!o || typeof o !== 'object' || out.length >= MAX_RESULTS) return;
    const v = o.videoRenderer;
    if (v && typeof v.videoId === 'string' && /^[\w-]{11}$/.test(v.videoId) && !seen.has(v.videoId)) {
      const length = text(v.lengthText);
      if (length) { // a live stream has none
        seen.add(v.videoId);
        out.push({ id: v.videoId, title: text(v.title).slice(0, 200), channel: text(v.ownerText || v.longBylineText).slice(0, 100), length });
      }
      return;
    }
    for (const x of Array.isArray(o) ? o : Object.values(o)) walk(x);
  })(data);
  return out;
}

/** Searches YouTube. @returns the videos found ([] if YouTube can't be reached or read) */
export async function searchYouTube(query) {
  const q = String(query || '').trim().slice(0, 100);
  if (!q) return [];
  try {
    const r = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, {
      // SOCS: past the cookie-consent page some countries get first
      headers: { 'User-Agent': UA, 'Accept-Language': 'en,zh;q=0.8', Cookie: 'SOCS=CAI' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return [];
    const html = await r.text();
    const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
    return m ? searchResults(JSON.parse(m[1])) : [];
  } catch {
    return [];
  }
}
