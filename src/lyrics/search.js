// Lyrics search that lets more through: LRCLIB only returns songs matching every word of the
// query, so a pasted YouTube title ("陳奕迅 Eason Chan《Shall We Talk》[Official MV]") finds
// nothing. Looser queries are tried after the one typed, and their results merged.

import { cleanTitle, bracketAlt } from './title.js';

const SCRIPT_RUN_RE = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+(?:\s+[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+)*|[\p{Script=Latin}0-9][\p{Script=Latin}0-9 .'’&-]*[\p{Script=Latin}0-9.]|[\p{Script=Latin}0-9]/gu;

/** An artist credit's separate names: "陳奕迅 Eason Chan" → 陳奕迅, Eason Chan; "A x B" → A, B. */
export function artistNames(artist) {
  const out = [];
  for (const part of artist.split(/\s*(?:[,、/&＆]|\s[xX×]\s)\s*/)) {
    const runs = part.match(SCRIPT_RUN_RE) || [];
    for (const r of runs.length > 1 ? runs : [part]) if (r.trim()) out.push(r.trim());
  }
  return out;
}

/** Queries to try, strictest first: as typed, cleaned of tags, each artist name + song, song alone. */
export function searchQueries(text) {
  const qs = [text.trim()];
  const { artist, track, query } = cleanTitle(text);
  qs.push(query);
  if (artist && track) {
    const names = artistNames(artist);
    if (names.length > 1) for (const n of names) qs.push(`${n} ${track}`);
  }
  if (track) qs.push(track);
  return [...new Set(qs.filter(Boolean))];
}

/**
 * @param {string} text what was typed (often the video title)
 * @param {(q: string) => Promise<import('./pick.js').LrclibTrack[]>} search
 * @returns {Promise<import('./pick.js').LrclibTrack[]>} results with synced lyrics, stricter queries' first
 */
export async function searchLoose(text, search, { limit = 15 } = {}) {
  const seen = new Set(), out = [];
  for (const q of searchQueries(text)) {
    for (const r of await search(q)) {
      if (!r.syncedLyrics || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/**
 * Queries for finding a video's lyrics on its own, best first: artist and song, with the other
 * names the title gives them in brackets, then the song alone.
 */
export function autoQueries(title) {
  const { artist, track, query } = cleanTitle(title);
  if (!query) return [];
  const tracks = [track, bracketAlt(title, track)].filter(Boolean);
  const artists = artist ? [artist, bracketAlt(title, artist)].filter(Boolean) : [];
  const qs = artists.flatMap((a) => tracks.map((t) => `${a} ${t}`));
  if (!artists.length) qs.push(query);
  qs.push(...tracks);
  return [...new Set(qs.filter(Boolean))];
}
