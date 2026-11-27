// Chooses the LRCLIB result that best fits a YouTube video.

const MAX_INTRO_SEC = 90;
const WORD_SYNC_SLACK_SEC = 2;

/**
 * @typedef {{ id: number, trackName: string, artistName: string, duration: number, syncedLyrics: string|null }} LrclibTrack
 * @param {LrclibTrack[]} results
 * @param {number} videoDuration seconds
 * @returns {{ result: LrclibTrack|null, mayNotMatch: boolean }}
 */
export function pickResult(results, videoDuration) {
  const synced = results.filter(r => r.syncedLyrics);
  if (synced.length === 0) return { result: null, mayNotMatch: false };

  // Music videos often add an intro or skit, so a video somewhat longer than the track is expected.
  const inWindow = synced
    .map(r => ({ r, extra: videoDuration - r.duration }))
    .filter(x => x.extra >= 0 && x.extra <= MAX_INTRO_SEC)
    .sort((a, b) => a.extra - b.extra);
  if (inWindow.length) {
    // Among results about as good as the best (within 2 s), prefer word-timed lyrics.
    const best = inWindow[0].extra;
    const worded = inWindow.find((x) => x.r.hasWordSync && x.extra - best <= WORD_SYNC_SLACK_SEC);
    return { result: (worded || inWindow[0]).r, mayNotMatch: false };
  }

  const closest = [...synced].sort(
    (a, b) => Math.abs(videoDuration - a.duration) - Math.abs(videoDuration - b.duration));
  return { result: closest[0], mayNotMatch: true };
}
