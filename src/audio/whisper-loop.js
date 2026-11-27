// Whisper sometimes gets stuck repeating a phrase until it runs out of tokens (a spoken Korean test
// line came back as one phrase 111 times). As Whisper itself does, such output is caught by being
// impossible for the audio's length, and decoded again differently.

import { syllables } from '../lyrics/lyricsfile.js';

const TOKENS_PER_SEC = 20, TOKENS_MIN = 16, TOKENS_MAX = 444; // more than any singing needs
const MAX_SYLLABLES_PER_SEC = 14; // faster than anyone sings (rap tops out near 10)
const CAP_SLACK = 4; // tokens: re-encoding the text may count a few differently

/** Tokens a chunk this long may produce: a loop stops there instead of at Whisper's limit. */
export function maxTokensFor(sec) {
  return Math.min(TOKENS_MAX, Math.ceil(sec * TOKENS_PER_SEC) + TOKENS_MIN);
}

/**
 * Whether a transcript is a loop: it ran to the token cap, or holds more syllables than the
 * audio could. @param {{ text: string, sec: number, tokens?: number|null, cap?: number|null }} t
 */
export function isLoop({ text, sec, tokens = null, cap = null }) {
  if (tokens !== null && cap !== null && tokens >= cap - CAP_SLACK) return true;
  return sec > 0 && syllables(text) / sec > MAX_SYLLABLES_PER_SEC;
}

/** A phrase repeated more than twice in a row, kept twice (the last resort for a loop). */
export function collapseRepeats(text) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length;) {
    let done = false;
    for (let k = 1; k <= 8 && !done; k++) {
      const unit = words.slice(i, i + k).join(' ');
      if (words.length - i < 3 * k) break;
      let n = 1;
      while (words.slice(i + n * k, i + (n + 1) * k).join(' ') === unit) n++;
      if (n >= 3) { out.push(...words.slice(i, i + 2 * k)); i += n * k; done = true; }
    }
    if (!done) out.push(words[i++]);
  }
  return out.join(' ');
}
