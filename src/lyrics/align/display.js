// Lines to show, in video time: those timed from the singing as timed, the rest at the usual
// shift (auto-sync), kept in order so they never overlap a timed neighbour. A line whose sweep has
// begun stays as it was shown: timing that arrives while it's being sung never makes it jump.

const FREEZE_LEAD = 0.3; // s before its start that a line's timing stops changing
// …except a line swept evenly (not timed yet) whose timing arrives early in its sweep: switching
// then costs a few syllables and fixes the rest. A long line is timed only once all of it is heard
// (老派約會之必要: a 9 s line's timing came 0.3 s before it began, and it was swept evenly to the end).
const ADOPT_SHARE = 0.2, ADOPT_MAX = 1; // share of the line, s at most, swept before it's too late

// A syllable sweeps until the next one starts (a held note), but not across a pause: where the
// separated vocals go quiet, it stops. On 陀飛輪 a line's last syllable otherwise crept on for
// 1.5 s of silence, and the sweep fell behind the singer.
const QUIET_REL = 0.15; // quiet: below this share of the line's median loudness…
const QUIET_FLOOR = 0.002; // …and at least this
const QUIET_FRAMES = 2; // 0.1 s frames in a row (a single dip between syllables isn't a pause)
const MIN_SWEEP = 0.12; // s a syllable sweeps at least
const STEP = 10; // loudness frames per second

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/**
 * @param {{ start: number, end: number, words: Array<{ start, end, from, to }> }} t a timed line
 * @param {(t: number) => number|undefined} level vocal loudness at video time t (0.1 s frames)
 */
const OVERLAP_MIN = 0.15; // s two timed lines must overlap before their meeting point is moved

/**
 * Word times in [a0, a1] moved linearly into [b0, b1] (new objects: the timed ones are shared).
 * A duet's bracketed part sung over the line (`overlap`) is timed on its own and left as it is
 * (隔離: one sung before its line was squashed onto the line's start, 6 syllables at once).
 */
const warp = (words, a0, a1, b0, b1) => words.map((w) => {
  if (w.overlap) return w;
  const f = (t) => b0 + ((Math.min(a1, Math.max(a0, t)) - a0) / (a1 - a0)) * (b1 - b0);
  return { ...w, start: f(w.start), end: f(w.end) };
});

/**
 * Lines timed in different windows can overlap where one ends and the next begins (All Eyes On
 * Me: a line timed from 59.8 s while the one before still had letters until 60.6 s; the singing
 * dips at 60.1 s, where the lyric file breaks them). They meet at the quietest moment in the
 * overlap, each line's syllables stretched or squeezed in order to fit.
 */
function meetAtQuiet(out, level) {
  for (let i = 0; i + 1 < out.length; i++) {
    const prev = out[i], next = out[i + 1];
    if (!prev.timed && !prev.frozen) continue;
    if (!next.timed || next.frozen || !prev.words?.length || !next.words?.length) continue;
    const prevEnd = Math.max(prev.end, ...prev.words.map((w) => w.end));
    const nextEnd = next.end;
    if (next.start > prevEnd - OVERLAP_MIN) continue;
    let b = null, quietest = Infinity;
    for (let k = Math.round(next.start * STEP); k <= Math.round(prevEnd * STEP); k++) {
      const v = level(k / STEP);
      if (v !== undefined && v < quietest) { quietest = v; b = k / STEP; }
    }
    if (b === null || b < prev.start + 0.3 || b > nextEnd - 0.3) continue;
    if (!prev.frozen) {
      prev.words = warp(prev.words, prev.start, prevEnd, prev.start, b);
      prev.end = b;
    }
    next.words = warp(next.words, next.start, nextEnd, b, nextEnd);
    next.start = b;
  }
}

/** Quiet threshold from a stretch's own loudness, or null if too little of it was heard. */
function quietLevel(start, end, level) {
  const heard = [];
  for (let k = Math.round(start * STEP); k < Math.round(end * STEP); k++) { const v = level(k / STEP); if (v > 0) heard.push(v); }
  return heard.length < 5 ? null : Math.max(QUIET_FLOOR, QUIET_REL * median(heard));
}

/**
 * Where the singing in [start, end) stops: after its last loud frame. For a line swept evenly, so
 * the sweep doesn't crawl on through the silence before the next line (rockstar: 1.5 s).
 */
export function voicedEnd(start, end, level) {
  const thr = quietLevel(start, end, level);
  if (thr === null) return end;
  for (let k = Math.round(end * STEP) - 1; k >= Math.round(start * STEP); k--) {
    if (level(k / STEP) >= thr) return Math.min(end, (k + 1) / STEP);
  }
  return end;
}

const MAIN_REL = 0.5; // the main singing: at least this share of the line's loudest (98th percentile)
const SIDE_MIN = 1; // s: quieter sound at a line's start or end this long is left out of its sweep
const MERGE = 5; // 0.1 s frames: loud stretches this close together are one

/**
 * The main singing in [start, end): where a line swept evenly should sweep. Quieter sound at
 * either end (backing vocals, ad-libs) lasting SIDE_MIN or more is left out (Starboy: 3 s of quiet
 * "ha ha" before a line the lyrics start right after the line before), and
 * so is loud singing that runs into the line's end after a long gap: the next line, begun early.
 */
export function voicedSpan(start, end, level) {
  const k0 = Math.round(start * STEP), k1 = Math.round(end * STEP);
  const heard = [];
  for (let k = k0; k < k1; k++) { const v = level(k / STEP); if (v > 0) heard.push(v); }
  if (heard.length < 5) return [start, end];
  heard.sort((x, y) => x - y);
  const loud = Math.max(QUIET_FLOOR, MAIN_REL * heard[Math.floor(heard.length * 0.98)]);
  const segs = []; // [first, last] frames of loud stretches
  for (let k = k0; k < k1; k++) {
    if (!(level(k / STEP) >= loud)) continue;
    const prev = segs[segs.length - 1];
    if (prev && k - prev[1] <= MERGE) prev[1] = k; else segs.push([k, k]);
  }
  if (!segs.length) return [start, voicedEnd(start, end, level)];
  const tail = segs[segs.length - 1];
  if (segs.length > 1 && tail[1] >= k1 - 2 && (tail[0] - segs[segs.length - 2][1]) / STEP >= SIDE_MIN) segs.pop();
  const first = segs[0][0] / STEP, last = (segs[segs.length - 1][1] + 1) / STEP;
  const s0 = first - start >= SIDE_MIN ? first : start;
  const e0 = end - last >= SIDE_MIN ? last : voicedEnd(start, end, level);
  return [s0, Math.max(e0, s0 + 0.3)];
}

const SILENT = 0.008; // separated vocals' loudness below this all through: nobody sings
const HEARD_SHARE = 0.8; // of a line's frames heard before it may count as silent

/**
 * Whether [start, end) was heard and nobody sang in it. Just the Two of Us: the lyric file crams
 * 16 chorus lines into 10 s of a sax solo, and they raced past while nothing was sung.
 */
export function silentSpan(start, end, level) {
  const k0 = Math.round(start * STEP), k1 = Math.round(end * STEP);
  if (k1 <= k0) return false;
  let heard = 0;
  for (let k = k0; k < k1; k++) {
    const v = level(k / STEP);
    if (v === undefined) continue;
    if (v >= SILENT) return false;
    heard++;
  }
  return heard >= HEARD_SHARE * (k1 - k0);
}

export function trimToVoice(t, level) {
  const thr = t.words?.length ? quietLevel(t.start, t.end, level) : null;
  if (thr === null) return t;
  /** start of the first pause beginning in [a, b), or null */
  const pauseIn = (a, b) => {
    let run = 0;
    for (let k = Math.ceil(a * STEP - 1e-9); k < b * STEP + QUIET_FRAMES; k++) {
      const v = level(k / STEP);
      run = v !== undefined && v < thr ? run + 1 : 0;
      if (run === QUIET_FRAMES) {
        const from = (k - QUIET_FRAMES + 1) / STEP;
        return from < b ? from : null;
      }
    }
    return null;
  };
  const words = t.words.map((w) => {
    const q = pauseIn(w.start + MIN_SWEEP, w.end);
    return q === null ? w : { ...w, end: Math.max(w.start + MIN_SWEEP, q) };
  });
  const last = Math.max(...words.map((w) => w.end));
  return { ...t, words, end: Math.min(t.end, last) };
}

/**
 * @param {Array<import('../lrc.js').Line & { words?: Array<{ start, end, from, to }> }>} lines album time
 * @param {Map<number, { start: number, end: number, words: Array<{ start, end, from, to }> }>} timed video time
 * @param {number} shift video − album, for lines not timed
 * @param {{ shown?: Array<import('../lrc.js').Line>|null, now?: number }} [opts] what was shown
 *   before (this function's last output) and the video time now: lines of `shown` whose sweep has
 *   begun by now are kept as they were; level: vocal loudness at a video time, to end syllables
 *   at pauses (see trimToVoice)
 * @returns {Array<import('../lrc.js').Line>} video time, same indexes as `lines`
 */
export function displayLines(lines, timed, shift, { shown = null, now = -Infinity, level = null } = {}) {
  const out = lines.map((l, i) => {
    const s = shown?.[i];
    let t = timed.get(i);
    const adopt = s && !s.timed && t && now - s.start < Math.min(ADOPT_MAX, ADOPT_SHARE * (s.end - s.start));
    if (s && s.start <= now + FREEZE_LEAD && !adopt) return { ...s, frozen: true };
    if (t && level) t = trimToVoice(t, level);
    if (t) return { ...l, start: t.start, end: Math.max(t.end, t.start + 0.1), words: t.words, timed: true };
    const words = l.words ? l.words.map((w) => ({ ...w, start: w.start + shift, end: w.end + shift })) : l.words;
    let start = l.start + shift, end = l.end + shift;
    // nobody sings while it would show: left out, not swept through the silence
    if (level && silentSpan(start, end, level)) return { ...l, start, end, words, timed: false, skip: true };
    // swept evenly: only over its main singing, not the silence or backing vocals around it
    if (level && !words) [start, end] = voicedSpan(start, end, level);
    return { ...l, start, end, words, timed: false };
  });
  if (level) meetAtQuiet(out, level);
  const fixed = (l) => l.timed || l.frozen;
  const move = (l, dt) => {
    l.start += dt; l.end += dt;
    if (l.words) l.words = l.words.map((w) => ({ ...w, start: w.start + dt, end: w.end + dt }));
  };
  // Lines overlapping a neighbour: when only the earlier line's tail overlaps (its last syllable
  // starts in time), the tail is trimmed (by the last pass). Otherwise an untimed line moves:
  // earlier if it runs into the timed line after it, later if the line before runs into it.
  const lastStart = (l) => (l.words?.length ? l.words[l.words.length - 1].start : l.start);
  const TAIL = 0.2; // s the earlier line's last syllable keeps at least
  for (let i = out.length - 2; i >= 0; i--) {
    const cur = out[i], next = out[i + 1];
    if (!fixed(cur) && fixed(next) && cur.end > next.start && lastStart(cur) + TAIL > next.start) move(cur, next.start - cur.end);
  }
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1], cur = out[i];
    if (!fixed(cur) && cur.start < prev.end && lastStart(prev) + TAIL > cur.start) move(cur, prev.end - cur.start);
  }
  // tails running into the next line (a held note): trimmed, unless that line starts before this
  // one (timed out of order): trimming to it hid the line as it began, its words still to sing
  for (let i = 0; i + 1 < out.length; i++) {
    if (out[i].end > out[i + 1].start && out[i + 1].start > out[i].start) out[i].end = Math.max(out[i].start + 0.1, out[i + 1].start);
  }
  return out.map(({ frozen, ...l }) => l);
}
