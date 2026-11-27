// Parses LRC lyric files and turns them into timed lines.

const STAMP_RE = /\[(\d+):(\d+)(?:\.(\d+))?\]/g;
const LEADING_STAMPS_RE = /^(?:\[\d+:\d+(?:\.\d+)?\])+/;
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]/i;

/**
 * @param {string} text
 * @returns {Array<{ time: number, text: string }>} sorted by time; empty-text entries kept
 */
export function parseLrc(text) {
  let offsetSec = 0;
  const entries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const off = line.match(OFFSET_RE);
    if (off) { offsetSec = Number(off[1]) / 1000; continue; }
    const lead = line.match(LEADING_STAMPS_RE);
    if (!lead) continue;
    const lyric = line.slice(lead[0].length).trim();
    for (const m of lead[0].matchAll(STAMP_RE)) {
      const frac = m[3] ? Number('0.' + m[3]) : 0;
      entries.push({ time: Number(m[1]) * 60 + Number(m[2]) + frac, text: lyric });
    }
  }
  // LRC convention: a positive offset makes lyrics appear earlier.
  for (const e of entries) e.time = Math.max(0, e.time - offsetSec);
  return entries.sort((a, b) => a.time - b.time);
}

/**
 * @typedef {{ start: number, end: number, text: string, breakBefore: boolean }} Line
 * @param {Array<{ time: number, text: string }>} entries
 * @returns {Line[]}
 */
export function buildLines(entries, { maxLineSec = 8, breakGapSec = 5 } = {}) {
  const lines = [];
  let prevWasEmpty = false;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e.text) { prevWasEmpty = true; continue; }
    const prev = lines[lines.length - 1];
    // Bilingual files repeat a timestamp for the translation: keep only the first line at a time.
    if (prev && prev.start === e.time) continue;
    let j = i + 1;
    while (j < entries.length && entries[j].time === e.time) j++;
    const next = entries[j];
    // An entry may carry its real end time (lyricsfile); otherwise it lasts until the next entry.
    const end = e.end > e.time ? e.end : Math.min(next ? next.time : Infinity, e.time + maxLineSec);
    const breakBefore = !prev || prevWasEmpty || e.time - prev.end >= breakGapSec;
    const line = { start: e.time, end, text: e.text, breakBefore };
    if (e.src !== undefined) line.src = e.src; // lets callers map lines back to their source
    lines.push(line);
    prevWasEmpty = false;
  }
  return lines;
}
