// Decides when the AI can't keep up: too many underruns (late chunks) within a short window.

/** @returns {{ report(nowSec: number): boolean }} report() returns true when the limit is reached */
export function underrunWatch({ limit = 3, windowSec = 20 } = {}) {
  const times = [];
  return {
    report(nowSec) {
      times.push(nowSec);
      while (times.length && nowSec - times[0] > windowSec) times.shift();
      return times.length >= limit;
    },
  };
}
