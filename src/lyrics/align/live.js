// Live lyrics timing from the singing (experimental). The offscreen document runs the MMS forced
// aligner's acoustic model on the separated vocals about 10 s before they're heard, and sends
// per-frame letter probabilities here (video time). Every run aligns the lyric text against the
// newest 20 s of them and times each line that lies fully inside, word by word.

import { forcedAlign } from './ctc-align.js';
import { latinLetters, romanizeLine } from './romanize.js';
import { bracketRanges } from '../backing.js';
import { normalizeText } from '../match.js';

/** The aligner model's letters (onnx-community/mms-300m-1130-forced-aligner-ONNX vocab.json). */
export const VOCAB = {
  "'": 28, a: 4, b: 20, c: 23, d: 16, e: 6, f: 27, g: 17, h: 18, i: 5, j: 25, k: 14, l: 15, m: 13,
  n: 7, o: 8, p: 21, q: 29, r: 12, s: 11, t: 10, u: 9, v: 24, w: 22, x: 30, y: 19, z: 26,
};

const FRAME = 0.02; // s, the model's frame step
const WINDOW = 20; // s aligned per run
const EDGE = 0.4; // s: a line this close to the window's ends may be cut off, so it waits
const STAR = -4; // log-prob per frame for sounds that aren't in the lyrics (ad-libs, backing vocals)
// "No letter" is made this much less likely, so letters the model hears only faintly (sung or
// romanized Korean) still get placed instead of the alignment stopping short of them.
const BLANK_BIAS = 3;
const MIN_LINE_LOGP = -7; // mean letter log-prob a timed line needs (instrumental scores ≈ −12)
const STRONG_LINE_LOGP = -2; // a line this clear may move the timing far (an edit in the video)
// s: a weaker line must agree with the shift of the lines timed before it. Timed lines agree to
// ~0.3 s; back-to-back lines with the same text (a chorus line sung twice) can slip a
// whole line (≈ 2.4 s) otherwise.
// Measured on the Gee MV: faint lines (mean below STRONG_LINE_LOGP) that slipped did so by
// 0.7–1 s, while lines that agreed with the lyric site did so within 0.3 s.
const MAX_JUMP = 0.5;
// An edit in the video: two lines in a row, both off by the same new shift, move it.
const EDIT_AGREE = 0.4, EDIT_MIN_LOGP = -3.5;
// Syllables spread far wider than the line (first to last syllable start) mean a wrong alignment.
const STRETCH = 1.5, STRETCH_SLACK = 1, MAX_UNIT_SEC = 3.5;
// The last syllable often soaks up the singing after it: the line ends at most this long after its
// last syllable starts, or as long as the lyrics say the line lasts, whichever is later.
const LAST_HOLD = 1.5;
// Second pass: a line not timed on its own is aligned within where the agreed shift puts it
// (± this much), for its syllables only; it never moves the shift.
const PLACE_PAD = 0.5;
// s: a line's last syllable may start at most this long after the next line would (counted from
// the line's own start, so it holds across an edit in the video)
const OVERRUN = 0.5;
// s: a line's length for these checks runs to the next line's start, up to this far past its own
// end (Better Now's lyric file ends lines early: one sung for 2.5 s is given 0.75 s, and every
// line was rejected as stretched)
const GAP_MAX = 3;
const VERIFY_TOL = 1; // s a line timed before the shift was agreed may differ from it
const SQUEEZE = 0.35; // syllables spread over less than this share of the line: squeezed in
// s: only lines expected this close to the window are tried: wide while the shift comes from
// elsewhere (auto-sync), narrow once lines timed here agree on it. A repeated chorus 20 s on is
// otherwise matched to this one's singing (Gee's second chorus kept matching the third).
const NEAR = 25, NEAR_KNOWN = 4;
// s: until lines timed here agree, a faint line may land at most this far from the shift it was
// given (auto-sync's, or the one saved from an earlier play: accurate to a few seconds); only a
// clear one may land farther (What is Love: a faint line matched to the first lines' singing, 6 s
// off, became the shift for every line and replaced the saved one)
const HINT_TOL = 4;
// s: lyrics transcribed from the singing are in video time already, each line from the stretch it
// was heard in: it's timed only starting within that stretch (from this long before it). However
// clearly heard elsewhere, its words there are another line's (The Boys, transcribed: a line timed
// 5.3 s early, in the line before's singing, and another 7 s late, lasting 0.02 s)
const IN_PLACE_PAD = 1;
const KEEP = 120; // s of frames remembered
const MIN_HEARD = 3; // s of frames a window needs
const HOLD_MAX = 2.5; // s: a syllable sweeps until the next one starts, but at most this long

// a bracketed part ending a line: about this long per character, within these bounds (s)
const BRACKET_PER_CHAR = 0.12, BRACKET_MIN = 0.3, BRACKET_MAX = 2.5;
/** A line's end, past its last syllable's if a bracketed part sweeps after it. */
// A duet's bracketed part is often the other singer, over the main line: aligned on its own
// near the line (from this long before it, as the other singer may start first, to this long
// after it, for an echo), at least this clearly heard. Its syllables are sung together: it's
// searched for in stretches only as long as they need (OVERLAP_PER_UNIT each, plus slack), so
// it can't spread over the whole line (隔離's "(誰想你…)" crawled over 3.3 s of its line and
// looked late; at most 0.8 s per syllable, it's found sung in 1 s at the line's start).
const OVERLAP_BEFORE = 0.5, OVERLAP_AFTER = 1.5, OVERLAP_MIN_LOGP = -3.5; // (earlier: it takes stray sounds from the line before)
const OVERLAP_PER_UNIT = 0.8, OVERLAP_SLACK = 0.5, OVERLAP_STEP = 0.25;
// Where the other singer is heard (voiceRuns), the bracket is looked for there instead, from this
// long before its line (it may start first); heard there but its words not, it's swept over it.
const RUN_BEFORE = 2.5, RUN_LEAD = 0.25;
const wordsEnd = (end, words) => Math.max(end, ...words.filter((w) => w.bracket).map((w) => w.end));

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

const READING_MIN = 4; // lines aligned under each reading before choosing
const READING_MARGIN = 0.3; // mean letter log-prob the other reading must be better by

const READING_EARLY_TIMED = 2; // lines the other reading has timed, this one none: switch now

/**
 * Which of two readings of the lyrics (Cantonese or Mandarin for Chinese characters) matches the
 * singing: 'alt' if the other one is clearly heard better, 'primary' if not, null until both have
 * been heard enough. The other reading wins at once if it has timed lines and this one none, and
 * it's heard better: waiting for READING_MIN lines each hid the first lines (傾城, sung in Mandarin
 * from Traditional lyrics: Cantonese timed nothing, and the lyrics showed only after 2 were sung).
 * @param {{ sum: number, n: number }} primary @param {{ sum: number, n: number }} alt
 * @param {{ primaryTimed?: number|null, altTimed?: number|null }} [timed] lines each has timed
 */
export function betterReading(primary, alt, { primaryTimed = null, altTimed = null } = {}) {
  const mean = (x) => (x.n ? x.sum / x.n : -Infinity);
  if (primaryTimed === 0 && altTimed >= READING_EARLY_TIMED && mean(alt) > mean(primary) + READING_MARGIN) return 'alt';
  if (primary.n < READING_MIN || alt.n < READING_MIN) return null;
  return mean(alt) > mean(primary) + READING_MARGIN ? 'alt' : 'primary';
}

export class LiveTiming {
  /**
   * @param {Array<{ start: number, end: number, text: string }>} lines lyric lines (album time)
   * @param {{ han?: (ch: string) => string|null, ja?: Object<string, string>|null, lang?: string|null, star?: number, skipBrackets?: boolean }} [opts]
   *   reading for Chinese characters; ja: Japanese kanji readings, read in context (romanizeLine); cost per frame of sounds that aren't in the lyrics; whether
   *   bracketed backing vocals are left out of the alignment (default: yes; on the Gee MV this
   *   timed 4 more lines and none worse); overlapBrackets: a duet, whose bracketed parts may be
   *   sung over the main line by the other singer (timed on their own, see #overlapBrackets);
   *   inPlace: lines already in video time (transcribed), each timed only within its own stretch
   */
  constructor(lines, { han = null, ja = null, lang = null, star = STAR, skipBrackets = true, overlapBrackets = false, inPlace = false } = {}) {
    this.lines = [];
    this.inPlace = inPlace; // lines in video time already (transcribed): each timed within its own stretch
    this.star = star;
    this.han = han || (() => null);
    this.ja = ja;
    this.lang = lang; // the song's language, for numbers in lines that don't show their own
    this.skipBrackets = skipBrackets;
    this.overlapBrackets = overlapBrackets; // a duet: bracketed parts timed where they're sung
    /** @type {((i: number, from: number, to: number) => Array<[number, number]>|null)|null}
     *  where the other singer is heard around line i (video time), set by the page (voices.js) */
    this.voiceRuns = null;
    this.units = [];
    this.norm = [];
    this.appendLines(lines);
    this.frames = new Map(); // frame index (video time / FRAME) → quantized row (q = −logp × 10)
    this.kMax = -Infinity;
    // where the newest emissions are: each run aligns the 20 s up to here (after a jump back in the
    // video, the singing now heard, not the farthest point heard before it)
    this.kAt = -Infinity;
    this.V = 0;
    /** @type {Map<number, { start: number, end: number, words: Array<{ start, end, from, to }>, logp: number }>} video time */
    this.timed = new Map();
    /** @type {Array<{ d: number, line: number|null }>} video − album start of recently timed lines */
    this.shiftEntries = [];
    this.heardFrames = 0;
    this.score = { sum: 0, n: 0 }; // mean letter log-prob of each line aligned, summed (reading choice)
    this.lastRun = null; // for the sync report
    /** @type {Map<number, { at: number, reason: string, mean: number|null }>} why lines weren't timed (latest try) */
    this.tried = new Map();
    this.farLines = new Map(); // line → { d, timing } of a recent far-off alignment (edit detection)
  }

  /** @param {{ t0: number, frameSec: number, T: number, V: number, data: Uint8Array|number[] }} e t0 in video time */
  addEmissions({ t0, frameSec, T, V, data }) {
    this.V = V;
    for (let i = 0; i < T; i++) {
      const k = Math.round((t0 + i * frameSec) / FRAME);
      if (!this.frames.has(k)) this.heardFrames++;
      this.frames.set(k, Uint8Array.from(data.slice(i * V, (i + 1) * V)));
      if (k > this.kMax) this.kMax = k;
    }
    if (T > 0) this.kAt = Math.round((t0 + (T - 1) * frameSec) / FRAME);
    if (this.frames.size > (KEEP / FRAME) * 1.2) {
      // keep what's around where we are, on both sides (a jump back leaves the later part ahead)
      for (const k of this.frames.keys()) if (Math.abs(k - this.kAt) > KEEP / FRAME) this.frames.delete(k);
    }
  }

  /** Adds lines after the ones given so far (transcribed lyrics arrive as they're sung). */
  appendLines(lines) {
    for (const l of lines) {
      this.lines.push(l);
      this.units.push(romanizeLine(l.text || '', { han: this.han, ja: this.ja, lang: this.lang, skipBrackets: this.skipBrackets }));
      this.norm.push(normalizeText(l.text));
    }
  }

  /**
   * Replaces the lines with `lines`, which holds the current ones (the same objects, in order) and
   * new ones among them (transcribed lyrics: an earlier stretch transcribed after a seek). Timing
   * found so far moves to the lines' new indexes.
   */
  insertLines(lines) {
    const at = new Map(lines.map((l, i) => [l, i]));
    const move = (map) => new Map([...map].filter(([i]) => at.has(this.lines[i])).map(([i, v]) => [at.get(this.lines[i]), v]));
    this.timed = move(this.timed);
    this.tried = move(this.tried);
    this.farLines.clear();
    this.lines = [];
    this.units = [];
    this.norm = [];
    this.appendLines(lines);
  }

  /** Share of the lines with letters the model can read (none for kana, Cyrillic, Thai…). */
  get alignableShare() {
    if (!this.units.length) return 0;
    return this.units.filter((us) => us.some((u) => u.letters)).length / this.units.length;
  }

  /** Seconds of singing heard so far (only chunks with singing are sent). */
  get heardSec() {
    return this.heardFrames * FRAME;
  }

  /**
   * video − album, from the recently timed lines that agree with another one (within MAX_JUMP):
   * one line alone may be matched to the wrong singing (rockstar's quiet first line was matched to
   * the loud start 6.5 s later, and the whole song jumped 6.5 s late until the next line came).
   */
  get shift() {
    const recent = this.shiftEntries.slice(-5);
    // only different lines agree: a line timed again from another window isn't a second opinion
    // (十分．愛: a line sung 8 s into its lyric span, timed twice, moved the song 8 s late)
    const agreed = recent.filter((x, a) => recent.some((y, b) => a !== b &&
      (x.line === null || x.line !== y.line) && Math.abs(x.d - y.d) <= MAX_JUMP));
    return agreed.length ? median(agreed.map((x) => x.d)) : null;
  }

  /** Shifts of recently timed lines, oldest first. Set as a list: each counts as its own line. */
  get shifts() {
    return this.shiftEntries.map((x) => x.d);
  }

  set shifts(ds) {
    this.shiftEntries = ds.map((d) => ({ d, line: null }));
  }

  /** Line i was timed at shift d: replaces the shift it was timed at before. */
  noteShift(i, d) {
    this.shiftEntries = this.shiftEntries.filter((x) => x.line !== i);
    this.shiftEntries.push({ d, line: i });
    if (this.shiftEntries.length > 20) this.shiftEntries.shift();
  }

  /**
   * Aligns the newest window. @param {{ hintD?: number|null, range?: { from: number, to: number }|null }} [opts]
   *   hintD: a shift from elsewhere (auto-sync), used until lines have been timed here; range: the
   *   shifts at which the video can hold the song (its length against the song's): while there's
   *   neither, a line timed outside it must be clearly heard (This Is America: a faint line from the
   *   middle, matched to the choir intro, was timed 50 s off and moved every line with it)
   * @returns {number[]} indexes of the lines whose timing this run set or changed
   */
  run({ hintD = null, range = null } = {}) {
    const V = this.V;
    if (!Number.isFinite(this.kAt) || !V) return [];
    const kTo = this.kAt, kFrom = kTo - Math.round(WINDOW / FRAME) + 1, T = kTo - kFrom + 1;
    const logp = new Float32Array(T * V);
    let present = 0;
    for (let i = 0; i < T; i++) {
      const row = this.frames.get(kFrom + i);
      if (row) {
        present++;
        for (let v = 0; v < V; v++) logp[i * V + v] = -row[v] / 10;
        logp[i * V] -= BLANK_BIAS;
      } else {
        logp.fill(-12, i * V, (i + 1) * V); // not sent (no singing in that chunk): silence
        logp[i * V] = -BLANK_BIAS;
      }
    }
    // chunks without singing are never sent: missing frames are silence, but some must be heard
    if (present < MIN_HEARD / FRAME) return [];
    const winFrom = kFrom * FRAME, winTo = (kTo + 1) * FRAME;
    const own = this.shift;
    const d = own ?? hintD;
    const near = own !== null ? NEAR_KNOWN : NEAR;

    // the lines to try: near where they're expected, else where the video can hold them, else all
    const pick = [];
    this.lines.forEach((l, i) => {
      if (d === null || (l.end + d >= winFrom - near && l.start + d <= winTo + near)) pick.push(i);
    });
    const tokens = [], gaps = new Set(), lineTok = new Map(), unitTok = new Map();
    for (const i of pick) {
      const from = tokens.length;
      this.units[i].forEach((u, ui) => {
        const uFrom = tokens.length;
        for (const ch of u.letters) if (VOCAB[ch] !== undefined) tokens.push(VOCAB[ch]);
        if (tokens.length > uFrom) { gaps.add(uFrom); unitTok.set(`${i}:${ui}`, [uFrom, tokens.length]); }
      });
      if (tokens.length > from) lineTok.set(i, [from, tokens.length]);
    }
    gaps.add(tokens.length);
    if (!tokens.length) return [];
    const r = forcedAlign(logp, T, V, tokens, 0, { gaps, starPenalty: this.star, free: true });
    if (!r) return [];

    const done = [];
    const stats = [];
    for (const [i, [a, b]] of lineTok) {
      if (r.spans.slice(a, b).some(([f]) => f === Infinity)) continue; // not (fully) in this window
      let sum = 0;
      for (let k = a; k < b; k++) {
        const [f0, f1] = r.spans[k];
        let s = 0;
        for (let f = f0; f <= f1; f++) s += logp[f * V + tokens[k]];
        sum += s / (f1 - f0 + 1);
      }
      const mean = sum / (b - a);
      const start = winFrom + r.spans[a][0] * FRAME, rawEnd = winFrom + (r.spans[b - 1][1] + 1) * FRAME;
      const line = this.lines[i], lyricDur = this.#lyricDur(i);
      stats.push({ i, mean: Math.round(mean * 100) / 100, start: Math.round(start * 100) / 100 });
      const reject = (reason, detail = null) => { this.tried.set(i, { at: winTo, reason, mean: Math.round(mean * 100) / 100, start, detail }); };
      if (mean < MIN_LINE_LOGP) { reject('weak'); continue; } // not this text being sung (or no singing)
      // may be cut off: waits for the next window. But while nothing here places the song, a clear
      // line cut only at the window's end is kept for now (its start is sound; the next window,
      // 5.85 s on, times all of it before it's sung): DINOSAUR's first loud line, 0.1 s too near
      // the end, waited a window, and the whispered lines before it went by unshown
      const cutEnd = rawEnd > winTo - EDGE;
      if (start < winFrom + EDGE || (cutEnd && !(this.shift === null && mean >= STRONG_LINE_LOGP))) { reject('edge'); continue; }
      const ranges = this.#unitRanges(i, unitTok);
      const lastStart = winFrom + r.spans[ranges[ranges.length - 1][0]][0] * FRAME;
      let longest = 0; // the longest syllable before the last one
      for (const [ua, ub] of ranges.slice(0, -1)) longest = Math.max(longest, (r.spans[ub - 1][1] + 1 - r.spans[ua][0]) * FRAME);
      if (lastStart - start > lyricDur * STRETCH + STRETCH_SLACK || longest > MAX_UNIT_SEC) {
        reject('stretched', { spread: Math.round((lastStart - start) * 100) / 100, lyricDur: Math.round(lyricDur * 100) / 100, longest: Math.round(longest * 100) / 100 });
        continue;
      }
      // its last syllable taken from the next line's singing (明年今日's last 年 matched the next
      // line's 你, 1.3 s after that line began, and pushed it late)
      const next = this.lines[i + 1];
      if (next && lastStart - start > next.start - line.start + OVERRUN) {
        reject('overrun', { spread: Math.round((lastStart - start) * 100) / 100, toNext: Math.round((next.start - line.start) * 100) / 100 });
        continue;
      }
      const end = Math.min(rawEnd, Math.max(lastStart + LAST_HOLD, start + lyricDur));
      const words = this.#overlapBrackets(i, this.#words(i, r.spans, unitTok, winFrom, end), logp, T, V, winFrom, start, end);
      const timing = { start, end: wordsEnd(end, words), words, logp: mean, margin: Math.min(start - winFrom, winTo - end), placed: false };
      // a weak match away from where the other lines put the song: more likely wrong than an edit,
      // unless the line before it moved by the same amount
      const known = this.shift, dLine = start - line.start;
      if (this.inPlace && (start < line.start - IN_PLACE_PAD || start > line.end)) { reject('far'); continue; }
      // before a line the song has already sung, or after one still to come, as placed where the
      // shift puts them: the same words sung elsewhere (This Is America: a short line timed
      // clearly 5.8 s early, at an earlier line's identical words, before the lines between)
      if (known !== null && this.#outOfOrder(i, start, known)) { reject('order'); continue; }
      if (known === null && hintD !== null && Math.abs(dLine - hintD) > HINT_TOL && mean < STRONG_LINE_LOGP) {
        // …unless the line before it is off by the same: then the shift it was given is wrong (The
        // Boys: loudness locked 38 s off, and lines heard faintly, pair after pair, at their real
        // shift were all turned away), as an edit is followed once the shift is known
        const prev = this.farLines.get(i - 1);
        if (mean >= EDIT_MIN_LOGP) this.farLines.set(i, { d: dLine, timing });
        if (!(mean >= EDIT_MIN_LOGP && prev && Math.abs(prev.d - dLine) <= EDIT_AGREE)) { reject('far'); continue; }
        this.shifts = [prev.d, dLine, dLine];
        this.#accept(i - 1, prev.timing, this.lines[i - 1], done);
        this.farLines.clear();
      }
      if (known !== null && Math.abs(dLine - known) > MAX_JUMP && mean < STRONG_LINE_LOGP) {
        const prev = this.farLines.get(i - 1);
        if (mean >= EDIT_MIN_LOGP) this.farLines.set(i, { d: dLine, timing });
        if (!(mean >= EDIT_MIN_LOGP && prev && Math.abs(prev.d - dLine) <= EDIT_AGREE)) { reject('far'); continue; }
        // the video was edited here: the shift moves, and the earlier line is timed too
        this.shifts = [prev.d, dLine, dLine];
        this.#accept(i - 1, prev.timing, this.lines[i - 1], done);
        this.farLines.clear();
      }
      // nothing places the song yet: away from where the video's length puts it, only a clearly
      // heard line counts (四月物語's video is as long as the song but sung 41.6 s later: its
      // first line, clear, was timed only once loudness locked, 5.6 s after it began)
      if (d === null && range && (dLine < range.from || dLine > range.to) && mean < STRONG_LINE_LOGP) {
        reject('outside');
        continue;
      }
      // the same text elsewhere in the song: only a known shift tells which one this is
      if (d === null && this.norm[i] && this.norm.filter((x) => x === this.norm[i]).length > 1) { reject('repeat'); continue; }
      this.#accept(i, timing, line, done);
    }
    this.#verify(done);
    this.#dropStaleAhead(done, winTo);
    if (own !== null) this.#placeLines(logp, T, V, winFrom, winTo, own);
    this.lastRun = { at: winTo, d, stats, picked: pick };
    for (const x of stats) { this.score.sum += x.mean; this.score.n++; }
    return done;
  }

  /**
   * Lines not timed on their own (repeats, faint singing): aligned one at a time inside the short
   * stretch where the agreed shift puts them, which only has to find their syllables.
   */
  #placeLines(logp, T, V, winFrom, winTo, shift) {
    this.lines.forEach((line, i) => {
      if (this.timed.get(i)?.placed === false) return; // timed on its own
      const from = line.start + shift - PLACE_PAD, to = line.end + shift + PLACE_PAD;
      if (from < winFrom + EDGE || to > winTo - EDGE) return;
      const f0 = Math.round((from - winFrom) / FRAME), f1 = Math.round((to - winFrom) / FRAME);
      const tokens = [], gaps = new Set(), unitTok = new Map();
      this.units[i].forEach((u, ui) => {
        const a = tokens.length;
        for (const ch of u.letters) if (VOCAB[ch] !== undefined) tokens.push(VOCAB[ch]);
        if (tokens.length > a) { gaps.add(a); unitTok.set(`${i}:${ui}`, [a, tokens.length]); }
      });
      gaps.add(tokens.length);
      if (!tokens.length) return;
      const r = forcedAlign(logp.subarray(f0 * V, f1 * V), f1 - f0, V, tokens, 0, { gaps, starPenalty: this.star });
      if (!r) return;
      let sum = 0;
      for (let k = 0; k < tokens.length; k++) {
        const [a, b] = r.spans[k];
        let x = 0;
        for (let f = a; f <= b; f++) x += logp[(f0 + f) * V + tokens[k]];
        sum += x / (b - a + 1);
      }
      const mean = sum / tokens.length;
      if (mean < MIN_LINE_LOGP) return; // its letters aren't heard: an even sweep is better
      const base = winFrom + f0 * FRAME;
      const start = base + r.spans[0][0] * FRAME, rawEnd = base + (r.spans[tokens.length - 1][1] + 1) * FRAME;
      const ranges = this.#unitRanges(i, unitTok);
      const lastStart = base + r.spans[ranges[ranges.length - 1][0]][0] * FRAME;
      // it must start where the shift puts it, with its syllables neither bunched up (singing
      // from elsewhere squeezed in) nor spread far wider than the line
      const lyricDur = this.#lyricDur(i), expected = line.start + shift;
      if (Math.abs(start - expected) > PLACE_PAD) return;
      // its last syllable can't start after the next line begins (rockstar: a line's last letters
      // were pushed to the end of the search and took the next line's first second)
      const nextStart = this.timed.get(i + 1)?.start ?? line.end + shift;
      if (lastStart >= nextStart) return;
      if (lastStart - start < lyricDur * SQUEEZE || lastStart - start > lyricDur * STRETCH + STRETCH_SLACK) return;
      const end = Math.min(rawEnd, Math.max(lastStart + LAST_HOLD, start + lyricDur));
      const words = this.#overlapBrackets(i, this.#words(i, r.spans, unitTok, base, end), logp, T, V, winFrom, start, end);
      this.timed.set(i, { start, end: wordsEnd(end, words), words, logp: mean, margin: -1, placed: true });
    });
  }

  /**
   * A duet's bracketed parts, aligned on their own within the line: the other singer's words sung
   * over the main ones (隔離: "(更有返效果)" over the end of the line). Each found clearly enough
   * replaces its after-the-line sweep with syllables marked `overlap`, swept alongside the main part.
   */
  #overlapBrackets(i, words, logp, T, V, winFrom, start, end) {
    if (!this.overlapBrackets) return words;
    const text = this.lines[i].text;
    let out = words;
    for (const [a, b] of bracketRanges(text)) {
      const units = romanizeLine(text.slice(a, b), { han: this.han, ja: this.ja }).filter((u) => u.letters);
      const tokens = [], gaps = new Set(), ranges = [];
      for (const u of units) {
        const t0 = tokens.length;
        for (const ch of u.letters) if (VOCAB[ch] !== undefined) tokens.push(VOCAB[ch]);
        if (tokens.length > t0) { gaps.add(t0); ranges.push({ u, t0, t1: tokens.length }); }
      }
      gaps.add(tokens.length);
      // sung with the phrase before it: a bracket no longer than that phrase (back to the last
      // space) goes with its last syllables, timed as they are (隔離: "誰管我 (誰想你)", the other
      // singer over the same 3 beats; 10 of its 14 brackets as long as the phrase before them)
      const lead = text.slice(0, a).trimEnd();
      const phraseFrom = lead.search(/\S+$/);
      const phrase = phraseFrom < 0 ? [] : this.units[i]
        .filter((u) => u.letters && !u.skipped && u.from >= phraseFrom && u.to <= lead.length)
        .map((u) => {
          const ws = out.filter((w) => !w.bracket && w.from >= u.from && w.to <= u.to);
          return ws.length ? { start: Math.min(...ws.map((w) => w.start)), end: Math.max(...ws.map((w) => w.end)) } : null;
        }).filter(Boolean);
      if (ranges.length && phrase.length >= ranges.length) {
        const with_ = phrase.slice(phrase.length - ranges.length);
        const syl = ranges.map(({ u }, k) => ({
          start: with_[k].start, end: with_[k].end,
          from: k === 0 ? a : a + u.from, to: k === ranges.length - 1 ? b : a + ranges[k + 1].u.from,
          bracket: true, overlap: true,
        }));
        out = [...out.filter((w) => !(w.bracket && w.from >= a && w.to <= b)), ...syl].sort((x, y) => x.from - y.from);
        continue;
      }
      const lo = Math.max(0, Math.round((start - OVERLAP_BEFORE - winFrom) / FRAME));
      const hi = Math.min(T, Math.round((end + OVERLAP_AFTER - winFrom) / FRAME));
      const len = Math.round((ranges.length * OVERLAP_PER_UNIT + OVERLAP_SLACK) / FRAME);
      if (!tokens.length || hi - lo < tokens.length) continue;
      // where to look: where the other singer is heard (voiceRuns), else all along the line
      const runs = (this.voiceRuns?.(i, start - RUN_BEFORE, end + OVERLAP_AFTER) || [])
        .filter(([x, y]) => y > start - RUN_BEFORE && x < end + OVERLAP_AFTER);
      const step = Math.round(OVERLAP_STEP / FRAME);
      const starts = [];
      if (runs.length) {
        for (const [x] of runs) {
          const k = Math.round((x - winFrom) / FRAME);
          for (const d of [-RUN_LEAD, 0, RUN_LEAD]) starts.push(Math.max(0, k + Math.round(d / FRAME)));
        }
      } else for (let s0 = lo; s0 < hi; s0 += step) starts.push(s0);
      // the stretch where it's heard best (the earliest, if two are as good)
      let best = null;
      for (const s0 of starts) {
        const s1 = Math.min(T, s0 + len);
        if (s1 - s0 >= tokens.length) {
          const rr = forcedAlign(logp.subarray(s0 * V, s1 * V), s1 - s0, V, tokens, 0, { gaps, starPenalty: this.star, free: true });
          if (rr && !rr.spans.some(([f]) => f === Infinity)) {
            let sum = 0;
            for (let k = 0; k < tokens.length; k++) {
              const [x, y] = rr.spans[k];
              let v = 0;
              for (let f = x; f <= y; f++) v += logp[(s0 + f) * V + tokens[k]];
              sum += v / (y - x + 1);
            }
            const mean = sum / tokens.length;
            if (!best || mean > best.mean) best = { mean, r: rr, f0: s0 };
          }
        }
      }
      if (!best || best.mean < OVERLAP_MIN_LOGP) {
        // its words not heard, but the other singer is: swept evenly over the longest such stretch
        const longest = runs.reduce((m, r2) => (!m || r2[1] - r2[0] > m[1] - m[0] ? r2 : m), null);
        if (!longest) continue;
        const [x, y] = longest, dt = (y - x) / ranges.length;
        const even = ranges.map(({ u }, k) => ({
          start: x + k * dt, end: x + (k + 1) * dt,
          from: k === 0 ? a : a + u.from, to: k === ranges.length - 1 ? b : a + ranges[k + 1].u.from,
          bracket: true, overlap: true,
        }));
        out = [...out.filter((w) => !(w.bracket && w.from >= a && w.to <= b)), ...even].sort((p, q) => p.from - q.from);
        continue;
      }
      const { r, f0 } = best;
      const at = (f) => winFrom + (f0 + f) * FRAME;
      const syl = ranges.map(({ u, t0, t1 }, k) => ({
        start: at(r.spans[t0][0]), end: at(r.spans[t1 - 1][1] + 1),
        from: k === 0 ? a : a + u.from, to: k === ranges.length - 1 ? b : a + ranges[k + 1].u.from,
        bracket: true, overlap: true,
      }));
      // held until the next syllable starts, as the main part's are
      for (let k = 0; k + 1 < syl.length; k++) syl[k].end = Math.max(syl[k].end, Math.min(syl[k + 1].start, syl[k].start + HOLD_MAX));
      out = [...out.filter((w) => !(w.bracket && w.from >= a && w.to <= b)), ...syl].sort((x, y) => x.from - y.from);
    }
    return out;
  }

  /** Keeps the timing from the window where the line sat most centrally (most context around it). */
  #accept(i, timing, line, done) {
    const old = this.timed.get(i);
    if (old && old.margin >= timing.margin) return;
    this.tried.delete(i);
    // timed before two lines agreed on the shift: kept only if it agrees once they do
    if (this.shift === null) timing.unverified = true;
    this.timed.set(i, timing);
    if (!old || Math.abs(old.start - timing.start) > 0.05) {
      this.noteShift(i, timing.start - line.start);
      if (!done.includes(i)) done.push(i);
    }
  }

  /**
   * Once lines agree on the shift, lines timed before that are checked against it: one far off was
   * matched to the wrong singing (Better Now's "better now" matched 7.6 s early, at the first
   * line's) and is dropped; the rest are kept.
   */
  #verify(done) {
    const shift = this.shift;
    if (shift === null) return;
    for (const [i, t] of this.timed) {
      if (!t.unverified) continue;
      if (Math.abs(t.start - this.lines[i].start - shift) > VERIFY_TOL) {
        this.timed.delete(i);
        this.tried.set(i, { at: this.lastRun?.at ?? 0, reason: 'disagreed', mean: Math.round(t.logp * 100) / 100, start: t.start });
        const k = done.indexOf(i);
        if (k >= 0) done.splice(k, 1);
      } else t.unverified = false;
    }
  }

  /**
   * Lines later in the song than the ones just timed, but timed with a shift the newest lines no
   * longer agree with, were timed before an edit in the video showed (What is Love: a chorus line
   * timed 3.7 s early, before the 3 s cut ahead of it): dropped, to be timed again.
   */
  #dropStaleAhead(done, at) {
    const shift = this.shift;
    if (shift === null || !done.length) return;
    const newest = Math.max(...done);
    for (const [j, t] of this.timed) {
      if (j <= newest || Math.abs(t.start - this.lines[j].start - shift) <= VERIFY_TOL) continue;
      this.timed.delete(j);
      this.tried.set(j, { at, reason: 'before edit', mean: Math.round(t.logp * 100) / 100, start: t.start });
    }
  }

  /** Whether line i starting at `start` comes before an earlier line or after a later one, among
   *  those timed where the shift puts them. */
  #outOfOrder(i, start, shift) {
    for (const [j, t] of this.timed) {
      if (j === i || Math.abs(t.start - this.lines[j].start - shift) > VERIFY_TOL) continue;
      if (j < i ? t.start > start : t.start < start) return true;
    }
    return false;
  }

  /** How long line i may be sung: to the next line's start, at most GAP_MAX past its own end. */
  #lyricDur(i) {
    const line = this.lines[i], next = this.lines[i + 1];
    const end = next ? Math.max(line.end, Math.min(next.start, line.end + GAP_MAX)) : line.end;
    return end - line.start;
  }

  /**
   * Token ranges of line i's syllables: its units that have letters, and each letter of a word
   * that fills letter by letter (as it's shown: "Monday"'s letters stretched into the next line's
   * singing are caught like a syllable would be).
   */
  #unitRanges(i, unitTok) {
    const out = [];
    this.units[i].forEach((u, ui) => {
      const r = unitTok.get(`${i}:${ui}`);
      if (!r) return;
      if (this.#letterwise(i, u, r)) for (let k = r[0]; k < r[1]; k++) out.push([k, k + 1]);
      else out.push(r);
    });
    return out;
  }

  /** Whether a unit is a word spelled as it's aligned, letter for letter (English, "corazón"). */
  #letterwise(i, u, [a, b]) {
    const text = this.lines[i].text.slice(u.from, u.to);
    return b - a === text.length && [...text].length === text.length && [...text].every((c) => latinLetters(c).length === 1);
  }

  /**
   * Sweep timings per unit (a Hangul syllable, a Han character, or each letter of an English word):
   * from its first letter until the next one starts (held notes), capped.
   */
  #words(i, spans, unitTok, winFrom, lineEnd) {
    const ws = [];
    this.units[i].forEach((u, ui) => {
      const range = unitTok.get(`${i}:${ui}`);
      if (!range) return;
      const [a, b] = range;
      if (this.#letterwise(i, u, range)) {
        // each letter fills as sung
        for (let j = 0; j < b - a; j++) {
          ws.push({ start: winFrom + spans[a + j][0] * FRAME, end: winFrom + (spans[a + j][1] + 1) * FRAME, from: u.from + j, to: u.from + j + 1 });
        }
        return;
      }
      ws.push({ start: winFrom + spans[a][0] * FRAME, end: winFrom + (spans[b - 1][1] + 1) * FRAME, from: u.from, to: u.to });
    });
    // bracketed backing parts (left out of the alignment): swept in the time between the words
    // around them, or after the last word, so "(I wanna know)" doesn't fill in a flash
    const runs = [];
    let run = null;
    for (const u of this.units[i]) {
      if (u.skipped) { if (run) run.to = u.to; else run = { from: u.from, to: u.to }; } else if (u.letters && run) { runs.push(run); run = null; }
    }
    if (run) runs.push(run);
    for (const r of runs) {
      const prev = ws.filter((w) => w.to <= r.from).at(-1), next = ws.find((w) => w.from >= r.to);
      const chars = this.lines[i].text.slice(r.from, r.to).replace(/[\s()（）]/g, '').length;
      let start = prev ? prev.end : (next ? next.start - BRACKET_MIN : lineEnd);
      const end = next ? next.start
        : Math.max(lineEnd, start + Math.min(BRACKET_MAX, Math.max(BRACKET_MIN, BRACKET_PER_CHAR * chars)));
      if (end - start < BRACKET_MIN) start = Math.max(prev ? prev.start + 0.02 : -Infinity, end - BRACKET_MIN);
      ws.push({ start, end, from: r.from, to: r.to, bracket: true });
    }
    ws.sort((a, b) => a.from - b.from);
    for (let k = 0; k < ws.length; k++) {
      if (ws[k].bracket) continue;
      const after = ws[k + 1];
      const next = after ? after.start : lineEnd;
      ws[k].end = Math.max(ws[k].end, Math.min(next, ws[k].start + HOLD_MAX));
      if (after?.bracket) ws[k].end = Math.max(ws[k].start + 0.02, Math.min(ws[k].end, next));
    }
    return ws;
  }
}
