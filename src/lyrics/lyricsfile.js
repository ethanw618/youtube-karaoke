// Reads LRCLIB's `lyricsfile` field: YAML with real line start/end times and, for many songs,
// per-word (or, for Chinese, per-phrase) start times. Only the small subset LRCLIB emits is parsed:
//
//   lines:
//   - text: Look at the stars
//     start_ms: 33370
//     end_ms: 34667
//     words:
//     - text: 'Look '
//       start_ms: 33370

import { buildLines } from './lrc.js';

const ITEM_RE = /^(\s*)- text:\s?(.*)$/;
const FIELD_RE = /^(\s*)(start_ms|end_ms):\s*(\d+)\s*$/;

// A quoted scalar may continue on the next row; plain scalars never do here.
function isClosed(raw) {
  if (raw.startsWith("'")) return /^'(?:[^']|'')*'$/.test(raw);
  if (raw.startsWith('"')) return /^"(?:[^"\\]|\\.)*"$/.test(raw);
  return true;
}

function decode(raw) {
  raw = raw.trim();
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  if (raw.startsWith('"')) {
    try { return JSON.parse(raw); } catch { return raw.slice(1, -1); }
  }
  return raw;
}

/**
 * @param {string} yaml
 * @returns {{ lines: Array<{ text: string, startMs: number|null, endMs: number|null,
 *   words: Array<{ text: string, startMs: number|null, endMs: number|null }> }> }}
 */
export function parseLyricsfile(yaml) {
  const lines = [];
  const rows = String(yaml || '').split(/\r?\n/);
  const start = rows.findIndex((r) => /^lines:\s*$/.test(r));
  if (start === -1) return { lines };

  let lineIndent = -1;
  let wordIndent = -1;
  let line = null;
  let word = null;
  for (let i = start + 1; i < rows.length; i++) {
    const row = rows[i];
    if (/^[A-Za-z_][\w-]*:/.test(row)) break; // next top-level key
    const item = row.match(ITEM_RE);
    if (item) {
      let raw = item[2].trim();
      while (!isClosed(raw) && i + 1 < rows.length) raw += ' ' + rows[++i].trim();
      const indent = item[1].length;
      if (lineIndent === -1) lineIndent = indent;
      if (indent === lineIndent) {
        line = { text: decode(raw), startMs: null, endMs: null, words: [] };
        lines.push(line);
        word = null;
      } else if (line) {
        wordIndent = indent;
        word = { text: decode(raw), startMs: null, endMs: null };
        line.words.push(word);
      }
      continue;
    }
    const field = row.match(FIELD_RE);
    if (field && line) {
      const key = field[2] === 'start_ms' ? 'startMs' : 'endMs';
      const target = word && field[1].length > wordIndent ? word : line;
      target[key] = Number(field[3]);
    }
  }
  return { lines: lines.filter((l) => l.startMs !== null) };
}

/** Maps word texts onto character ranges of the line text; null if they don't line up. */
function mapWords(text, words, lineEnd) {
  if (!words.length) return null;
  const out = [];
  let cursor = 0;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    const needle = w.text.trim();
    if (w.startMs === null || !needle) return null;
    const from = text.indexOf(needle, cursor);
    if (from === -1) return null;
    cursor = from + needle.length;
    const next = words[k + 1];
    const end = w.endMs ?? (next && next.startMs !== null ? next.startMs : lineEnd * 1000);
    out.push({ start: w.startMs / 1000, end: end / 1000, from, to: cursor });
  }
  return out;
}

/**
 * Builds timed lines (same shape as lrc.js `buildLines`, plus `words`) from a parsed lyricsfile.
 * @returns {Array<import('./lrc.js').Line & { words: Array<{ start, end, from, to }>|null }>}
 */
export function linesFromLyricsfile(parsed) {
  const entries = [];
  for (const l of parsed.lines) {
    const text = l.text || l.words.map((w) => w.text).join('').trim();
    entries.push({ time: l.startMs / 1000, text, end: l.endMs !== null ? l.endMs / 1000 : undefined, src: l });
  }
  const lines = buildLines(entries).map((line) => {
    const src = line.src;
    delete line.src;
    line.words = mapWords(line.text, src.words, line.end);
    return line;
  });
  lines.forEach((line, i) => {
    if (line.words && !plausibleWords(line, lines[i + 1])) line.words = null;
  });
  return lines;
}

const WORDS_MIN_SHARE = 0.35; // a line's words start over at least this share of its time…
const WORD_MAX_SEC = 3.5; // …and none but the last lasts longer than this…
// …and no more than this share of its syllables come faster than anyone sings (a short word now
// and then may: "the" in fast rap)
const FAST_SYLLABLES_PER_SEC = 14, FAST_MAX_SHARE = 0.25;
const LATIN_LETTERS_PER_SYLLABLE = 3; // about; a Han character, kana or Hangul block is one
const GAP_MAX = 3; // s past a line's end that it may still be sung (lyric files end lines early)

/**
 * Some lyric files' word timing can't be real (Better Now: a line sung for 2.5 s has all its words
 * within 0.3 s; its first word lasts 6.9 s). Following it, the sweep races ahead, waits and jumps;
 * an even sweep is better.
 */
function plausibleWords(line, next) {
  const ws = line.words;
  if (ws.length < 3) return true;
  for (let k = 0; k + 1 < ws.length; k++) if (ws[k + 1].start - ws[k].start > WORD_MAX_SEC) return false;
  const end = next ? Math.max(line.end, Math.min(next.start, line.end + GAP_MAX)) : line.end;
  if (ws[ws.length - 1].start - ws[0].start < WORDS_MIN_SHARE * (end - line.start)) return false;
  // This Is America: one "yeah" held 0.66 s, then four more words within 0.3 s; following it, the
  // sweep crawled, then raced through the rest
  let fast = 0, all = 0;
  for (let k = 0; k + 1 < ws.length; k++) {
    const n = syllables(line.text.slice(ws[k].from, ws[k].to));
    all += n;
    if (n > FAST_SYLLABLES_PER_SEC * (ws[k + 1].start - ws[k].start)) fast += n;
  }
  return !all || fast <= FAST_MAX_SHARE * all;
}

/** About how many syllables some text has, for how fast it can be sung. */
export function syllables(word) {
  const latin = (word.match(/\p{Script=Latin}/gu) || []).length;
  const other = (word.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  return latin / LATIN_LETTERS_PER_SYLLABLE + other;
}
