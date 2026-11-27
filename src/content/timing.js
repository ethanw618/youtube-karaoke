// Where in the lyrics we are: video time minus the auto-sync shift and the manual fine-tune.
// (Look-ahead aligns the picture with the sound, so the engine delay is no longer subtracted.)

/** @returns {number} album (lyrics) time in seconds */
export function lyricTime(videoT, autoOffset, manualOffset) {
  return videoT - (autoOffset ?? 0) - (manualOffset || 0);
}

// s of singing the AI gets to place the song before loudness may
export const AI_FALLBACK_SEC = 30;

/**
 * What moves the lyrics: auto-sync's loudness estimate `r`, or the AI timing. The AI's timed lines
 * are far more precise: once two agree (aiShift), their shift wins. Loudness waits while the AI has
 * heard less than AI_FALLBACK_SEC of singing, and a loudness guess that isn't a lock doesn't move
 * lyrics the AI has begun to time (1st of tha Month: one line timed at −5.7, loudness +22.2).
 * @param {{ state: string, offset: number|null }} r
 * @param {{ aiOn: boolean, aiShift: number|null, aiHeardSec: number, aiTimed: number }} ai
 */
export function syncEstimate(r, { aiOn, aiShift, aiHeardSec, aiTimed }) {
  if (aiOn && aiShift !== null) return { ...r, state: 'locked', offset: Math.round(aiShift * 100) / 100 };
  if (aiOn && aiHeardSec < AI_FALLBACK_SEC) return { ...r, state: 'listening', offset: null };
  if (aiOn && aiTimed > 0 && r.state === 'tentative') return { ...r, state: 'listening', offset: null };
  return r;
}
