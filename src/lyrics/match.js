// Matches a transcription of the sung vocals against the known lyric lines, to learn which lines
// are being sung. Whisper on singing is often garbled, so the comparison is character-bigram
// similarity (works for Hangul, CJK and Latin alike) over windows of 1–3 consecutive lines.

import { foldHanzi } from './hanzi-fold.js';
import { latinLanguage } from './align/numbers.js';

const MAX_WINDOW = 3;
const ACCEPT = 0.25; // minimum similarity
const MARGIN = 0.1; // must beat the best window elsewhere by this much
const REPEAT_SCORE = 0.05; // windows this close to the best may be repeats (choruses)
const REPEAT_TEXT = 0.8; // ...if their text is this similar
const MIN_CHARS = 4;
const MIN_SHARED = 3; // shared character bigrams, on top of the similarity score
// Whisper's well-known inventions on silence/music (normalized): never anchors.
const HALLUCINATIONS = [
  'thankyouforwatching', 'thanksforwatching', 'pleasesubscribe', 'likeandsubscribe', 'subscribe',
  '시청해주셔서감사합니다', '구독과좋아요', '구독', 'ご視聴ありがとうございました', 'チャンネル登録',
  '谢谢观看', '謝謝觀看', '请不吝点赞', '請不吝點贊', '字幕', 'amaraorg',
];

/** NFKC, lower case, no punctuation or spaces; Traditional Chinese folded to Simplified, since
 * Whisper writes either for Chinese and Cantonese singing whatever the lyrics use. */
export function normalizeText(s) {
  return foldHanzi(String(s || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, ''));
}

/** Removes bracketed tags Whisper adds ([Music], (applause)) and music symbols. */
function stripTags(s) {
  return String(s || '').replace(/\[[^\]]*\]|\([^)]*\)|[♪♫♬♩]/g, ' ');
}

function isHallucination(norm) {
  return HALLUCINATIONS.some((h) => norm.includes(h) && h.length >= norm.length * 0.4);
}

function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) || 0) + 1);
  }
  return m;
}

function overlap(a, b) {
  const A = bigrams(normalizeText(a)), B = bigrams(normalizeText(b));
  let inter = 0, na = 0, nb = 0;
  for (const [k, v] of A) { na += v; inter += Math.min(v, B.get(k) || 0); }
  for (const v of B.values()) nb += v;
  return { inter, dice: na + nb ? (2 * inter) / (na + nb) : 0 };
}

/** Dice coefficient over character bigrams of the normalized texts (0..1). */
export function similarity(a, b) {
  return overlap(a, b).dice;
}

/** Whisper language for the lyrics' script. */
export function languageHint(lines) {
  const text = lines.map((l) => l.text || '').join('');
  const count = (re) => (text.match(re) || []).length;
  const hangul = count(/\p{Script=Hangul}/gu);
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const han = count(/\p{Script=Han}/gu);
  const letters = count(/\p{L}/gu) || 1;
  if (hangul / letters > 0.2) return 'korean';
  if (kana / letters > 0.1) return 'japanese';
  if (han / letters > 0.2) return 'chinese';
  // Latin letters: English, Spanish or French by their common words; else null (Whisper detects it
  // from the singing), not English
  return latinLanguage(lines.map((l) => l.text || '').join('\n'));
}

/**
 * @param {string} text transcription of one chunk
 * @param {Array<{ start: number, end: number, text: string }>} lines lyric lines (album time)
 * @param {{ hintD?: number|null, videoMid?: number|null }} [opts] current shift and the chunk's
 *   middle (video time), used to pick between repeats of the same text
 * @returns {null | { from, to, score, second, albumStart, albumEnd }}
 */
export function matchTranscript(text, lines, { hintD = null, videoMid = null } = {}) {
  text = stripTags(text);
  const norm = normalizeText(text);
  if (norm.length < MIN_CHARS || isHallucination(norm)) return null;
  const windows = [];
  for (let i = 0; i < lines.length; i++) {
    if (!normalizeText(lines[i].text)) continue;
    for (let w = 1; w <= MAX_WINDOW && i + w <= lines.length; w++) {
      const to = i + w - 1;
      const joined = lines.slice(i, to + 1).map((l) => l.text || '').join(' ');
      windows.push({ from: i, to, text: joined, score: similarity(text, joined) });
    }
  }
  if (!windows.length) return null;
  windows.sort((a, b) => b.score - a.score);
  const top = windows[0];
  if (top.score < ACCEPT || overlap(text, top.text).inter < MIN_SHARED) return null;

  // Repeats of the same text (choruses): choose by the current shift, else the earliest.
  const repeats = windows.filter((w) => w.score >= top.score - REPEAT_SCORE && similarity(w.text, top.text) >= REPEAT_TEXT);
  const mid = (w) => (lines[w.from].start + lines[w.to].end) / 2;
  const touches = (a, b) => a.from <= b.to && a.to >= b.from;
  const distinct = repeats.some((r) => !touches(r, top));
  let chosen = top;
  if (distinct) {
    // The same text occurs in several places (a chorus): only the current shift can tell which.
    if (hintD === null || videoMid === null) return null;
    chosen = repeats.reduce((a, b) => (Math.abs(videoMid - mid(b) - hintD) < Math.abs(videoMid - mid(a) - hintD) ? b : a));
  }

  // Rivals: windows that don't overlap any occurrence of the matched text.
  const second = windows.find((w) => !repeats.some((r) => touches(w, r)) && !touches(w, chosen))?.score ?? 0;
  if (chosen.score - second < MARGIN) return null;

  return {
    from: chosen.from, to: chosen.to, score: chosen.score, second,
    albumStart: lines[chosen.from].start, albumEnd: lines[chosen.to].end,
  };
}
