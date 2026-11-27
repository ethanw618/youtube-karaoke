// Chooses the LRCLIB result that best fits a YouTube video.

const MAX_INTRO_SEC = 90;
const WORD_SYNC_SLACK_SEC = 2;

/**
 * @typedef {{ id: number, trackName: string, artistName: string, duration: number, syncedLyrics: string|null }} LrclibTrack
 * @param {LrclibTrack[]} results
 * @param {number} videoDuration seconds
 * @param {{ title?: string|null }} [opts] the video's title: songs it names are preferred
 * @returns {{ result: LrclibTrack|null, mayNotMatch: boolean }}
 */
export function pickResult(results, videoDuration, { title = null } = {}) {
  let synced = results.filter(r => r.syncedLyrics);
  if (synced.length === 0) return { result: null, mayNotMatch: false };
  // Songs the video's title names come first, the best named winning (nameInTitle); the length
  // only chooses among those. A search for the artist and song also finds the album named after the song (Oh!:
  // "Sweet Talking Baby", 4 s off the video's length, beat "Oh!", 25 s off).
  if (title) {
    const named = synced.map((r) => ({ r, n: nameInTitle(r.trackName, title) })).filter((x) => x.n > 0);
    const longest = Math.max(0, ...named.map((x) => x.n));
    if (longest) synced = named.filter((x) => x.n === longest).map((x) => x.r);
  }

  // Music videos often add an intro or skit, so a video somewhat longer than the track is expected.
  const inWindow = synced
    .map(r => ({ r, extra: videoDuration - r.duration }))
    .filter(x => x.extra >= 0 && x.extra <= MAX_INTRO_SEC)
    .sort((a, b) => a.extra - b.extra);
  if (inWindow.length) {
    // Among results about as good as the best (within 2 s), prefer word-timed lyrics.
    const best = inWindow[0].extra;
    const worded = inWindow.find((x) => x.r.hasWordSync && x.extra - best <= WORD_SYNC_SLACK_SEC);
    return { result: (worded || inWindow[0]).r, mayNotMatch: false };
  }

  const closest = [...synced].sort(
    (a, b) => Math.abs(videoDuration - a.duration) - Math.abs(videoDuration - b.duration));
  return { result: closest[0], mayNotMatch: true };
}

const words = (s) => String(s || '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * How well the title names a song: 0 if it doesn't; else more for a longer name, and a little more
 * if its bracketed parts appear too. They needn't ("(feat. …)"), but a Korean MV titled "Oh!" is
 * "Oh!", not "Oh! (Japanese Ver.)".
 */
export function nameInTitle(trackName, title) {
  const name = words(String(trackName || '').replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）/g, ' '));
  if (!name) return 0;
  const t = ` ${words(title)} `;
  if (!t.includes(` ${name} `)) return 0;
  return 2 * name.length + (t.includes(` ${words(trackName)} `) ? 1 : 0);
}
