// Lyrics from what's sung: each transcribed chunk (Whisper, on the Mac) becomes lyric lines in
// video time, placed over the chunk's sung span. The timing model then times their syllables.

const MAX_LINE = 40; // characters
const SAME_CHUNK_SEC = 1; // s a new chunk may overlap what's transcribed already (chunk edges)
// after sentence punctuation: Latin marks only before a space ("3.50" and "Oh..." stay whole)
const BREAK = /(?<=[.!?…,;])\s+|(?<=[。！？，、])\s*/u;
const HAS_WORD = /[\p{L}\p{N}]/u;
const NOISE = /\[[^\]]*\]|\([^)]*\)|（[^）]*）|[♪♫]/gu; // "[Music]", "(applause)", notes

const visible = (s) => s.replace(/\s/g, '').length;

/** Pieces of at most MAX_LINE characters: at word boundaries, or anywhere in unspaced text. */
function shorten(piece) {
  if (piece.length <= MAX_LINE) return [piece];
  const out = [];
  let cur = '';
  for (const word of piece.split(/\s+/)) {
    if (word.length > MAX_LINE) {
      if (cur) { out.push(cur); cur = ''; }
      for (let i = 0; i < word.length; i += MAX_LINE) out.push(word.slice(i, i + MAX_LINE));
      continue;
    }
    if (cur && cur.length + 1 + word.length > MAX_LINE) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * @param {string} text one chunk's transcript
 * @param {number} t1 @param {number} t2 the chunk's sung span, video time
 * @returns {Array<{ start: number, end: number, text: string, breakBefore: false }>}
 */
export function transcriptLines(text, t1, t2) {
  const clean = String(text || '').replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
  if (!HAS_WORD.test(clean)) return [];
  const split = clean.split(BREAK).map((p) => p.trim()).filter(Boolean);
  // a piece of punctuation alone ("..."): joined to the next piece (or the previous, at the end)
  const joined = [];
  let carry = '';
  for (const p of split) {
    if (!HAS_WORD.test(p)) { carry = carry ? `${carry} ${p}` : p; continue; }
    joined.push(carry ? `${carry} ${p}` : p);
    carry = '';
  }
  if (carry && joined.length) joined[joined.length - 1] += ` ${carry}`;
  const pieces = joined.flatMap(shorten);
  const total = pieces.reduce((n, p) => n + visible(p), 0);
  const out = [];
  let t = t1;
  pieces.forEach((p, k) => {
    const end = k === pieces.length - 1 ? t2 : t + ((t2 - t1) * visible(p)) / total;
    out.push({ start: t, end, text: p, breakBefore: false });
    t = end;
  });
  return out;
}

export class TranscribedLyrics {
  constructor() {
    /** @type {Array<{ start: number, end: number, text: string, breakBefore: boolean }>} time order */
    this.lines = [];
    this.spans = []; // [t1, t2] of the chunks transcribed so far
  }

  /**
   * Adds a chunk's lines, unless that stretch already has lines (transcribed again after a seek
   * back). @returns the lines added
   */
  add({ t1, t2, text }) {
    // already covered: after a seek back, chunks start elsewhere and only partly overlap the old ones
    const overlap = this.spans.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, t2) - Math.max(a, t1)), 0);
    if (overlap > Math.min(SAME_CHUNK_SEC, 0.5 * (t2 - t1))) return [];
    const added = transcriptLines(text, t1, t2);
    if (!added.length) return []; // noise only: a later try at this stretch may hear words
    this.spans.push([t1, t2]);
    this.lines.push(...added);
    this.lines.sort((a, b) => a.start - b.start);
    return added;
  }
}
