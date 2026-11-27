// Hong Kong KTV-style lyric schedule: two slots (upper-left 0, lower-right 1) that alternate,
// with a countdown before each run of lines that follows a break.

import { splitDuetLine, singerLabel, cjkLyrics } from './duet.js';

// s a line stays lit after its last syllable before the next one takes its place (else it went
// as its last syllable was still sweeping: 隔離, 12 lines left with 1–2 characters unlit)
const LIT_HOLD = 0.15;
const READ_AHEAD = 0.5; // s the line after still shows before it's sung, however long one is held
/** When a line is fully lit: its end, or its last syllable's if that ends later (a trimmed end). */
const litBy = (line) => Math.max(line.end, ...(line.words || []).map((w) => w.end));

/**
 * A line that must go before it's fully lit (the line after next needs its place): its syllables
 * sped up from where it starts so it's lit by `by` (a copy; else as it is).
 */
function litInTime(line, by) {
  const last = litBy(line);
  if (!line.words?.length || last <= by) return line;
  const s0 = Math.min(line.start, ...line.words.map((w) => w.start));
  if (by <= s0) return line;
  const f = (t) => (t <= s0 ? t : s0 + ((t - s0) * (by - s0)) / (last - s0));
  return { ...line, end: Math.min(line.end, by), words: line.words.map((w) => ({ ...w, start: f(w.start), end: f(w.end) })) };
}

/**
 * When a line's (or a pair's part's) place is free again: once lit and held, but by `cap` (the
 * line that needs the place next shows), and never before `floor` (the lyric line's end); and the
 * line as it must be shown to be lit by then.
 */
function placeFree(line, cap, floor = line.end) {
  const free = Math.max(floor, Math.min(litBy(line) + LIT_HOLD, cap));
  return { free, line: litInTime(line, free - LIT_HOLD) };
}

/**
 * @typedef {import('./lrc.js').Line} Line
 * @typedef {{ line: Line, index: number, slot: 0|1, showFrom: number, hideAt: number }} Item
 * @typedef {{ items: Item[], countdowns: Array<{ from: number, to: number }> }} Schedule
 */

/**
 * Lines sung by both singers at once with different words (a duet's bracketed part sung over the
 * line: duet.js) show as two lines together, upper and lower, before the alternation goes on; a
 * label marks where the singer changes ("男："). singers: false (duet singers off) shows the pairs
 * still, but no line coloured or labelled by its singer.
 * @returns {Schedule}
 */
export function buildSchedule(lines, { leadSec = 4, holdSec = 1, singers = true } = {}) {
  const runs = [];
  // lines nobody sings (display.js silentSpan) aren't shown; the next one sung starts a new run,
  // with its countdown, as after any break
  let skipped = false;
  lines.forEach((line, index) => {
    if (line.skip) { skipped = true; return; }
    if (line.breakBefore || skipped || runs.length === 0) runs.push([]);
    skipped = false;
    runs[runs.length - 1].push({ line, index });
  });
  if (!runs.length) return { items: [], countdowns: [], singers };

  // When each run's first pair appears: leadSec early, but never before the previous run's last line ends.
  const runShow = runs.map((run, r) => {
    const prevEnd = r > 0 ? runs[r - 1][runs[r - 1].length - 1].line.end : 0;
    return Math.max(0, prevEnd, run[0].line.start - leadSec);
  });

  const items = [];
  const countdowns = [];
  let prevSinger;
  const cjk = cjkLyrics(lines);
  const labelFor = (line, force) => {
    const s = line.singer ?? null;
    const label = singers && s && (force || s !== prevSinger) ? singerLabel(s, line.singerName, cjk) : null;
    prevSinger = s;
    return label;
  };
  runs.forEach((run, r) => {
    const last = run[run.length - 1].line;
    const clearAt = r + 1 < runs.length ? Math.min(last.end + holdSec, runShow[r + 1]) : last.end + holdSec;
    // each place (0 upper-left, 1 lower-right) is free from when its last line ends
    const free = [runShow[r], runShow[r]];
    const runItems = [];
    run.forEach(({ line, index }, k) => {
      const pair = splitDuetLine(line);
      if (pair) {
        const showFrom = Math.max(free[0], free[1]);
        // the next line needs one place, the one after it the other: the part sung on longer takes
        // the place needed later, so it finishes as sung (隔離 at 1:00: a bracket ran 1.1 s on)
        const soon = (k + 1) % 2, later = k % 2;
        const lm = litBy(pair.main), lo = litBy(pair.other);
        // (neither sung on longer: the main part above, KTV style)
        const slotOf = lo > lm ? { main: soon, other: later } : lm > lo ? { main: later, other: soon } : { main: 0, other: 1 };
        const capOf = (slot) => (run[k + (slot === soon ? 1 : 2)]?.line.start ?? Infinity) - READ_AHEAD;
        const m = placeFree(pair.main, capOf(slotOf.main), line.end), o = placeFree(pair.other, capOf(slotOf.other), line.end);
        runItems.push({ line: m.line, index, slot: slotOf.main, showFrom, pair: true, label: labelFor(pair.main, true) });
        runItems.push({ line: o.line, index, slot: slotOf.other, showFrom, pair: true, label: singers ? singerLabel(pair.other.singer, line.otherName, cjk) : null });
        free[slotOf.main] = m.free;
        free[slotOf.other] = o.free;
        prevSinger = undefined; // the line after a pair is labelled again
      } else {
        // a line's place is the one it has without pairs: a line turning into a pair once its
        // bracket is timed doesn't move the lines after it to the other place
        const slot = k % 2;
        const p = placeFree(line, (run[k + 2]?.line.start ?? Infinity) - READ_AHEAD);
        runItems.push({ line: p.line, index, slot, showFrom: free[slot], label: labelFor(line, false) });
        free[slot] = p.free;
      }
    });
    // a line stays until the next one in its place appears (or the run clears)
    runItems.forEach((it, k) => {
      const after = runItems.slice(k + 1).find((x) => x.slot === it.slot);
      items.push({ ...it, hideAt: after ? after.showFrom : clearAt });
    });
    countdowns.push({ from: runShow[r], to: run[0].line.start });
  });
  return { items, countdowns, singers };
}

/**
 * Pure function of t: safe for seeking in any direction.
 * @returns {{ slots: [object|null, object|null], dots: number }}
 */
export function frameState(schedule, t) {
  const slots = [null, null];
  const shownFrom = [-Infinity, -Infinity];
  for (const it of schedule.items) {
    if (t < it.showFrom || t >= it.hideAt || it.showFrom < shownFrom[it.slot]) continue;
    const { start, end, text } = it.line;
    const progress = Math.min(1, Math.max(0, (t - start) / (end - start)));
    slots[it.slot] = { index: it.index, text, progress, sweep: sweepAt(it.line, t), singer: schedule.singers === false ? null : it.line.singer ?? null,
      label: it.label ?? null, pair: !!it.pair };
    shownFrom[it.slot] = it.showFrom;
  }
  let dots = 0;
  for (const c of schedule.countdowns) {
    if (t >= c.from && t < c.to) dots = Math.min(4, Math.max(1, Math.ceil(c.to - t)));
  }
  return { slots, dots };
}

/** UTF-16 start index of each visible character (spaces skipped, surrogate pairs counted once). */
function visiblePositions(text) {
  const positions = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff) continue; // low surrogate: part of the previous character
    if (!/\s/.test(text[i])) positions.push(i);
  }
  return positions;
}

/** Converts "this many visible characters sung" (fractional) into a position in the text. */
function positionAt(text, positions, done) {
  if (positions.length === 0 || done >= positions.length) return { charIndex: text.length, charFraction: 0 };
  const n = Math.floor(Math.max(0, done));
  return { charIndex: positions[n], charFraction: Math.max(0, done) - n };
}

/**
 * Where the sweep is inside a line, spreading time evenly over non-space characters.
 * @returns {{ charIndex: number, charFraction: number }} charIndex indexes into text
 */
export function sweepPosition(text, progress) {
  const positions = visiblePositions(text);
  if (progress >= 1) return { charIndex: text.length, charFraction: 0 };
  return positionAt(text, positions, Math.max(0, progress) * positions.length);
}

/**
 * Where the sweep is at time t. Lines with word timings (`line.words`, each { start, end, from, to }
 * in seconds and UTF-16 indexes) sweep word by word, evenly within each word; others sweep evenly
 * over the whole line.
 */
export function sweepAt(line, t) {
  if (!line.words) {
    const progress = Math.min(1, Math.max(0, (t - line.start) / (line.end - line.start)));
    return sweepPosition(line.text, progress);
  }
  const positions = visiblePositions(line.text);
  const countBefore = (idx) => positions.filter((p) => p < idx).length;
  let done = 0;
  for (const w of line.words) {
    if (t < w.start) break;
    if (t >= w.end) { done = countBefore(w.to); continue; }
    const f = (t - w.start) / (w.end - w.start);
    done = countBefore(w.from) + f * (countBefore(w.to) - countBefore(w.from));
    break;
  }
  if (t >= litBy(line)) done = positions.length; // (not at a trimmed end: the sweep would jump)
  return positionAt(line.text, positions, done);
}

/** When each line (by index) first appears on screen. @returns {Map<number, number>} */
export function showTimes(lines, opts) {
  const at = new Map();
  for (const it of buildSchedule(lines, opts).items) if (!(at.get(it.index) <= it.showFrom)) at.set(it.index, it.showFrom);
  return at;
}
