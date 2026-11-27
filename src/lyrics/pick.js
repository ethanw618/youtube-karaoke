// Chooses the LRCLIB result that best fits a YouTube video.

import { artistNames } from './search.js';

const MAX_INTRO_SEC = 90;
// s a video may be shorter than its song and still fit (lyric sites round lengths: The Boys' copy
// timed to the 319.96 s video says 320)
const SHORTER_SEC = 2;
const ROUNDING_SEC = 1; // a length this close either way is the same (Unforgettable: 191.98 s video, 192 s song)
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
  // Songs the video's title names come first, the best named winning (nameInTitle): a search for
  // the artist and song also finds the album named after the song (Oh!: "Sweet Talking Baby", 4 s
  // off the video's length, beat "Oh!", 25 s off). Then the artists it names (a search for the song
  // alone finds others' songs of that name), then lyrics in its script (a Korean MV's title carries
  // Hangul; the song's Japanese and English versions are found alongside). The length only
  // chooses among what's left.
  if (title) {
    synced = preferBest(synced, (r) => nameInTitle(r.trackName, title));
    synced = preferBest(synced, (r) => (artistInTitle(r, title) ? 1 : 0));
    synced = preferBest(synced, (r) => scriptMatch(r.syncedLyrics, title));
  }

  // Music videos often add an intro or skit, so a video somewhat longer than the track is expected.
  const inWindow = synced
    .map(r => ({ r, extra: videoDuration - r.duration }))
    .filter(x => x.extra >= -SHORTER_SEC && x.extra <= MAX_INTRO_SEC)
    // a video at least as long as the song first (an intro), then one a rounding shorter
    .sort((a, b) => rank(a.extra) - rank(b.extra));
  if (inWindow.length) {
    // Among results about as good as the best (within 2 s), prefer word-timed lyrics.
    const best = inWindow[0].extra;
    const worded = inWindow.find((x) => x.r.hasWordSync && rank(x.extra) - rank(best) <= WORD_SYNC_SLACK_SEC);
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

const rank = (extra) => (extra >= -ROUNDING_SEC ? Math.abs(extra) : MAX_INTRO_SEC - extra);

/**
 * Whether the title names the result's artist, apart from the song's own name (a title that's
 * just "Unforgettable" doesn't name the act called Unforgettable: it beat Nat King Cole's song).
 */
function artistInTitle(r, title) {
  const song = words(String(r.trackName || '').replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）/g, ' '));
  const rest = song ? ` ${words(title)} `.replace(` ${song} `, ' ') : title;
  return artistNames(r.artistName || '').some((a) => nameInTitle(a, rest) > 0);
}

/** The items scoring highest, if any scores above 0; else all of them. */
function preferBest(items, score) {
  const scored = items.map((r) => ({ r, s: score(r) }));
  const best = Math.max(0, ...scored.map((x) => x.s));
  return best > 0 ? scored.filter((x) => x.s === best).map((x) => x.r) : items;
}

const HANGUL = /\p{Script=Hangul}/u, KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SCRIPT_MIN = 10; // characters of it the lyrics need

/** 1 if the lyrics are in the script the title shows (Hangul, or kana), else 0. */
function scriptMatch(lyrics, title) {
  const count = (re) => (String(lyrics || '').match(new RegExp(re.source, 'gu')) || []).length;
  if (HANGUL.test(title)) return count(HANGUL) >= SCRIPT_MIN ? 1 : 0;
  if (KANA.test(title)) return count(KANA) >= SCRIPT_MIN ? 1 : 0;
  return 0;
}
