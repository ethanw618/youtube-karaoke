// Where in the lyrics we are: video time minus the auto-sync shift and the manual fine-tune.
// (Look-ahead aligns the picture with the sound, so the engine delay is no longer subtracted.)

/** @returns {number} album (lyrics) time in seconds */
export function lyricTime(videoT, autoOffset, manualOffset) {
  return videoT - (autoOffset ?? 0) - (manualOffset || 0);
}

// s of singing the AI gets to place the song before loudness may
export const AI_FALLBACK_SEC = 30;
// s: a loudness lock this far from the AI's latest timed line doesn't move the lyrics
export const AI_DISAGREE_SEC = 4;
// a loudness lock this confident shows the lyrics before the AI has timed a line (What You Won't
// Do for Love: locked at +0.46, 0.63; the AI never timed the first line, and the lyrics waited
// for its second, 1.5 s into the first); the wrong locks seen scored lower (Not Like Us: 0.34)
export const LOUD_SURE = 0.5;
// s: how far the song may sit outside "starts with the video, any extra length is intro"
export const SHIFT_SLACK_SEC = 15;

/**
 * Shifts (video − album) at which a video this long can hold a song this long: from the song
 * starting a little before the video to all the video's extra length being intro, give or take
 * SHIFT_SLACK_SEC (an intro over a faded-out end). Null when either length is unknown, or the
 * video is clearly shorter (an edit: anything goes).
 * This Is America: one line from the middle matched the choir intro, 50 s off in a video as long
 * as the song, and every line showed 50 s early.
 * @returns {{ from: number, to: number }|null}
 */
export function plausibleShifts(videoDur, trackDur) {
  if (!(videoDur > 0) || !(trackDur > 0)) return null;
  const extra = videoDur - trackDur;
  if (extra < -SHIFT_SLACK_SEC) return null;
  return { from: -SHIFT_SLACK_SEC, to: Math.max(0, extra) + SHIFT_SLACK_SEC };
}

/**
 * What moves the lyrics: auto-sync's loudness estimate `r`, or the AI timing. The AI's timed lines
 * are far more precise: once two agree (aiShift), their shift wins. Loudness waits while the AI has
 * heard less than AI_FALLBACK_SEC of singing, and a loudness guess that isn't a lock doesn't move
 * lyrics the AI has begun to time (1st of tha Month: one line timed at −5.7, loudness +22.2). Nor
 * does a lock far from the AI's latest timed line (Not Like Us: one line timed at −1.2, loudness
 * locked at −20.8 on an intro the lyrics leave out, and showed lines 20 s early).
 * @param {{ state: string, offset: number|null }} r
 * @param {{ aiOn: boolean, aiShift: number|null, aiHeardSec: number, aiTimed: number, aiLastShift?: number|null }} ai
 *   aiLastShift: video − album start of the line the AI timed last
 */
export function syncEstimate(r, { aiOn, aiShift, aiHeardSec, aiTimed, aiLastShift = null }) {
  if (aiOn && aiShift !== null) return { ...r, state: 'locked', offset: Math.round(aiShift * 100) / 100 };
  if (aiOn && aiHeardSec < AI_FALLBACK_SEC && !(aiTimed === 0 && r.state === 'locked' && r.confidence >= LOUD_SURE)) {
    return { ...r, state: 'listening', offset: null };
  }
  // a line the AI timed close to where loudness put the song: the two agree, and the AI's is exact
  // (Good-bye Baby: loudness locked 2.8 s early on singing the lyrics leave out; the AI's first line
  // had the shift right 6 s before a second line agreed with it)
  if (aiOn && aiTimed > 0 && r.offset !== null && aiLastShift !== null &&
    Math.abs(r.offset - aiLastShift) <= AI_DISAGREE_SEC) return { ...r, state: 'locked', offset: Math.round(aiLastShift * 100) / 100 };
  if (aiOn && aiTimed > 0 && r.state === 'tentative') return { ...r, state: 'listening', offset: null };
  if (aiOn && aiTimed > 0 && r.offset !== null && aiLastShift !== null &&
    Math.abs(r.offset - aiLastShift) > AI_DISAGREE_SEC) return { ...r, state: 'listening', offset: null };
  return r;
}
