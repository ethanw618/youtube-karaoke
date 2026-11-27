// Hong Kong KTV duets: when the two singers sing different words at the same time, the screen
// shows both as lines of their own, each in its singer's colour and sweeping at once (十分愛's KTV
// video, 3:24–3:34: "男：…" above, "女：…" below). A lyric line whose bracketed part is sung over
// it (align/live.js `overlap`) is split that way here; a label marks who sings ("男：").

import { bracketRanges } from './backing.js';

const OTHER = { male: 'female', female: 'male', low: 'high', high: 'low', voice1: 'voice2', voice2: 'voice1' };
const LABEL = { male: '男', low: '男', female: '女', high: '女', both: '合' };
const LABEL_EN = { male: 'M', low: 'M', female: 'F', high: 'F', both: 'Both' };
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/u;

const CJK_SHARE = 0.3; // of the lines with words: a Cantopop song's English chorus still counts as Chinese

/**
 * Whether lyrics are in Chinese, Japanese or Korean (their labels are 男 / 女 / 合): enough of their
 * lines are, not just one (a credit or an ad-lib in an English song).
 */
export function cjkLyrics(lines) {
  const worded = lines.filter((l) => /\p{L}/u.test(l.text || ''));
  return worded.length > 0 && worded.filter((l) => CJK.test(l.text)).length >= CJK_SHARE * worded.length;
}

/** The other singer of a duet, or null (both, or not known). */
export const otherSinger = (s) => OTHER[s] ?? null;

/**
 * The KTV label for a singer: 男 / 女 / 合 (M / F / Both for lyrics not in Chinese, Japanese or
 * Korean), or a named singer's name; null if not known.
 */
export const singerLabel = (s, name = null, cjk = true) => (cjk ? LABEL : LABEL_EN)[s] ?? ((s === 'voice1' || s === 'voice2') ? name : null);

/**
 * @param {{ start: number, end: number, text: string, singer?: string, words?: Array<{ start, end, from, to, overlap? }> }} line
 * @returns {{ main: object, other: object }|null} the main part (its text without the bracketed
 *   part sung over it) and that part (its words without the brackets), each a line of its own
 *   with re-indexed words and a singer; null if no part of the line is sung over it
 */
export function splitDuetLine(line) {
  const over = (line.words || []).filter((w) => w.overlap);
  if (!over.length) return null;
  const text = line.text;
  const cut = bracketRanges(text).filter(([a, b]) => over.some((w) => w.from >= a && w.to <= b));
  if (!cut.length) return null;
  // the main text: the cut parts taken out, spaces closed up
  const map = new Map();
  let main = '';
  for (let i = 0; i < text.length; i++) {
    if (cut.some(([a, b]) => i >= a && i < b)) continue;
    if (/\s/.test(text[i]) && (main === '' || /\s$/.test(main))) continue;
    map.set(i, main.length);
    main += text[i];
  }
  const trimmed = main.replace(/\s+$/, '');
  const reindex = (w, m, len) => {
    const at = [];
    for (let i = w.from; i < w.to; i++) if (m.has(i) && m.get(i) < len) at.push(m.get(i));
    return at.length ? { ...w, from: Math.min(...at), to: Math.max(...at) + 1 } : null;
  };
  const mainWords = line.words.filter((w) => !w.overlap).map((w) => reindex(w, map, trimmed.length)).filter(Boolean);
  // the other part: the cut parts' insides, without their brackets
  const omap = new Map();
  let other = '';
  for (const [a, b] of cut) {
    if (other) other += ' ';
    for (let i = a + 1; i < b - 1; i++) { omap.set(i, other.length); other += text[i]; }
  }
  const otherWords = over.map((w) => reindex(w, omap, other.length)).filter(Boolean)
    .map(({ bracket, overlap, ...w }) => w);
  const singer = line.singer ?? null;
  return {
    main: { ...line, text: trimmed, words: mainWords, singer },
    other: {
      start: Math.min(...otherWords.map((w) => w.start)), end: Math.max(...otherWords.map((w) => w.end)),
      text: other, words: otherWords, singer: otherSinger(singer),
    },
  };
}
