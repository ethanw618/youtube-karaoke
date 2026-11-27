// Where in the lyrics we are: video time minus the auto-sync shift and the manual fine-tune.
// (Look-ahead aligns the picture with the sound, so the engine delay is no longer subtracted.)

/** @returns {number} album (lyrics) time in seconds */
export function lyricTime(videoT, autoOffset, manualOffset) {
  return videoT - (autoOffset ?? 0) - (manualOffset || 0);
}
