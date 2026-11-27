// How a video's saved timing changes.
//
// The manual offset (the ±0.5 s buttons) is a fine-tune on top of the auto-sync shift that was in
// use when it was made, stored as `offsetBase` (null when auto-sync was off). When auto-sync
// locks more than 1 s away from that base, the fine-tune no longer applies: keeping it would throw
// the lyrics off by that much, so it is dropped. A manual offset saved without a base (older
// versions) is dropped at the next lock.

const MOVED = 1; // s

/** The user changed the manual offset while auto-sync's shift was `base` (or null). */
export function applyManualOffset(saved, offset, base) {
  return { ...saved, offset, offsetBase: typeof base === 'number' ? base : null };
}

/**
 * Auto-sync locked at `autoOffset`, found by `by`: 'ai' (lines timed from the singing agreed) or
 * 'loudness'. @returns the new stored record for `video:<id>`
 */
export function applyAutoOffset(saved, autoOffset, by) {
  const next = { ...saved, autoOffset };
  if (by) next.autoBy = by;
  else delete next.autoBy;
  delete next.offsetMigrated; // replaced by offsetBase
  const base = saved.offsetBase;
  const stillApplies = typeof base === 'number' && Math.abs(autoOffset - base) <= MOVED;
  if (!stillApplies && saved.offset) {
    next.offset = 0;
    next.offsetBase = null;
  }
  return next;
}

/**
 * The manual offset to use over lyrics timed from the singing, whose shift is `shift` (null: not
 * placed yet): only a fine-tune made at about that shift. One made with no shift to go by, or
 * far from it, would throw the timed lyrics off by itself (用背脊唱情歌: an old −9.5 s nudge put
 * the AI-timed opening 9.5 s early until the AI locked and dropped it).
 */
export function manualOffsetFor(offset, base, shift) {
  if (!offset || shift === null || shift === undefined) return offset || 0;
  return typeof base === 'number' && Math.abs(shift - base) <= MOVED ? offset : 0;
}

/**
 * Whether a saved auto-sync shift still stands, now that the AI has timed `aiTimed` lines: one the
 * AI's timed lines agreed on does; one loudness found (or an older version saved, unmarked) only
 * until the AI times a line (1st of tha Month: loudness saved +22.2 s, 28 s from the singing).
 */
export function savedOffsetHolds(by, aiTimed) {
  return by === 'ai' || aiTimed === 0;
}
