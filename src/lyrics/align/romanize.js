import { KANA_UNIT, kanaLetters, isSokuon } from './kana.js';
import { numberHanzi, englishNumber, japaneseNumber, koreanNumber, spanishNumber, frenchNumber, latinLanguage } from './numbers.js';

import { bracketRanges } from '../backing.js';

export { numberHanzi, englishNumber };

const NUMBER = /^([0-9０-９]+)(st|nd|rd|th)?$/i;

// lyric text → Latin letters for the MMS forced aligner (vocab a–z and '), split into
// display units (a Hangul syllable, a Latin word, a Han character) so each unit gets a time.

const INITIALS = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const MEDIALS = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const FINALS = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

/** Revised Romanization of one Hangul syllable (no sound-change rules), or null. */
export function hangulSyllable(ch) {
  const c = ch.codePointAt(0) - 0xac00;
  if (c < 0 || c > 11171) return null;
  return INITIALS[Math.floor(c / 588)] + MEDIALS[Math.floor((c % 588) / 28)] + FINALS[c % 28];
}

// English words sung differently from how the aligner reads their letters (it expects letters
// to sound as in most languages: "gee" would be a hard g). Respelled as sung.
const RESPELL = { gee: 'ji' };

const KANA_ONLY = new RegExp(`^${KANA_UNIT}$`, 'u');

// letters that dropping accents doesn't turn into a–z
const SPECIAL = { œ: 'oe', Œ: 'oe', æ: 'ae', Æ: 'ae', ß: 'ss', ø: 'o', Ø: 'o', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', ı: 'i' };

/** A Latin-script word as a–z and ' (accents dropped: "Corazón" → corazon, "cœur" → coeur). */
export function latinLetters(word) {
  return [...word].map((c) => SPECIAL[c] ?? c).join('').normalize('NFD').replace(/[^A-Za-z']/g, '').toLowerCase();
}

const IS_HAN = /\p{Script=Han}/u;
const KANA_RUN = new RegExp(`^(?:${KANA_UNIT})+`, 'u');
// kana that follow a noun as particles, not as the end of a verb or adjective written in kana
const PARTICLE_START = 'をはがのへでにともや';
const SURU_START = 'しすさせ'; // 愛してる: a noun + する, read the Chinese-derived way
// common lyric words whose reading the table can't pick: one reading per character, in order
const WORDS = {
  明日: ['ashi', 'ta'], 今日: ['kyo', 'u'], 昨日: ['kino', 'u'], 一人: ['hito', 'ri'], 二人: ['futa', 'ri'],
  大人: ['oto', 'na'], 今夜: ['kon', "'ya"], 僕: ['boku'], 私: ['watashi'], 俺: ['ore'], 愛: ['ai'],
  何度: ['nan', 'do'], 可愛: ['ka', 'wai'], 美味: ['o', 'i'], 度: ['do'], 何: ['nani'], 今: ['ima'], 人: ['hito'], 時: ['toki'], 日: ['hi'], 君: ['kimi'], 夢: ['yume'],
};
// a kanji run followed by kana other than these is a native word (指切り yubikiri, 見上げる)
const COMPOUND_AFTER = PARTICLE_START + 'なだ' + SURU_START;
const IS_DIGIT = /^[0-9０-９]$/;
const digitOf = (c) => (IS_DIGIT.test(c || '') ? Number(c.normalize('NFKC')) : null);
const DICT_ENDING = /(?:ru|u|ku|gu|su|tsu|nu|bu|mu)$/; // a kun reading's last mora as a dictionary form

const WORDS_LONGEST_FIRST = Object.entries(WORDS).sort((a, b) => b[0].length - a[0].length);

/** The word in WORDS that the character at `at` is part of (the longest), and its place in it. */
function knownWord(text, at) {
  for (const [w, readings] of WORDS_LONGEST_FIRST) {
    for (let k = 0; k < w.length; k++) {
      if (text.startsWith(w, at - k) && text[at] === w[k]) return readings[k];
    }
  }
  return null;
}

/**
 * A kanji's reading in Japanese text: a common word's (WORDS); the Chinese-derived (on) reading
 * inside a compound of kanji or before する; else the native (kun) one, without the ending written
 * in kana after it ("明るい": akarui → aka; "込めて": komeru → ko).
 */
function kanjiLetters(text, at, ja) {
  const known = knownWord(text, at);
  if (known) return known;
  const entry = ja[text[at]];
  if (!entry) return '';
  const [on, kunList] = entry.split('|');
  const kuns = kunList ? kunList.split(',') : [];
  // a counter after a number (1番 ichiban)
  if (digitOf(text[at - 1]) !== null && on) return on;
  // a noun (before a particle, or alone): a reading that isn't a verb's dictionary form (光 hikari)
  const noun = () => kuns.find((k) => !DICT_ENDING.test(k)) || kuns[0];
  if (IS_HAN.test(text[at - 1] || '') || IS_HAN.test(text[at + 1] || '') || !kuns.length) {
    let end = at + 1;
    while (IS_HAN.test(text[end] || '')) end++;
    const tail = text.slice(end).match(KANA_RUN)?.[0] || '';
    if (!kuns.length || !tail || COMPOUND_AFTER.includes(tail[0])) return on || kuns[0] || '';
    // a native word: its last kanji is read with its ending below, the ones before as nouns
    if (end > at + 1) {
      const n = noun();
      return DICT_ENDING.test(n) ? n.replace(DICT_ENDING, '') || n : n;
    }
  }
  const after = text.slice(at + 1).match(KANA_RUN)?.[0] || '';
  if (!after || PARTICLE_START.includes(after[0])) return noun();
  const kana = [...after.matchAll(new RegExp(KANA_UNIT, 'gu'))].map((x) => x[0]);
  let prev = '';
  const heard = kana.map((k) => (prev = kanaLetters(k, prev) || prev)).join('');
  // a verb's sound change (咲いた, 待って, 読んだ): its stem without the dictionary-form mora
  const verb = kuns.find((k) => /(?:ku|gu|tsu|ru|u|mu|bu|nu)$/.test(k) && k.length > 2);
  if (verb && /^(?:i|tt|n[dt])/.test(heard)) return verb.replace(DICT_ENDING, '');
  // an i-adjective before く/か/け (強く, 強かった): its stem
  const adj = kuns.find((k) => /[^i]i$/.test(k));
  if (adj && /^k[uae]/.test(heard)) return adj.slice(0, -1);
  // the kun reading and stem whose dictionary ending shares the most with what's written after
  let best = null;
  for (const k of kuns) {
    for (let p = 1; p < k.length; p++) {
      let n = 0;
      while (p + n < k.length && n < heard.length && k[p + n] === heard[n]) n++;
      if (n && (!best || n > best.n)) best = { stem: k.slice(0, p), n };
    }
  }
  if (SURU_START.includes(after[0]) && (!best || best.n < 2) && on) return on;
  if (best) return best.stem;
  // the ending changed entirely (見る → 見て): the stem without its dictionary-form mora
  const dict = kuns.find((k) => DICT_ENDING.test(k) && k.replace(DICT_ENDING, ''));
  return dict ? dict.replace(DICT_ENDING, '') : noun();
}


/**
 * @param {string} text one lyric line
 * @param {{ han?: (ch: string) => string|null, ja?: Object<string, string>|null, skipBrackets?: boolean }} [opts]
 *   romanizer for Han characters; ja: Japanese kanji readings ("on|kun,kun"), used instead of han
 *   and read in context (see kanjiLetters); lang: the song's language for numbers in a line of Latin
 *   script that doesn't show its own ('english', 'spanish', 'french'); skipBrackets: bracketed parts (backing vocals) get no letters, so they aren't aligned
 * @returns {Array<{ from: number, to: number, letters: string, skipped?: true }>} UTF-16 ranges in
 *   text; letters may be '' (punctuation, unknown characters): such units get no time of their own;
 *   `skipped`: a bracketed word left out (skipBrackets)
 */
export function romanizeLine(text, { han = () => null, ja = null, lang = null, skipBrackets = false } = {}) {
  const units = [];
  const skip = skipBrackets ? bracketRanges(text) : []; // "(…)": usually backing vocals
  // a Latin-script word, accents and all ("Corazón", "l'été"), is one unit
  const re = new RegExp(`[0-9０-９]+(?:st|nd|rd|th)?(?![A-Za-z])|[0-9０-９]+|[A-Za-zÀ-ɏ']+|${KANA_UNIT}|\\p{Script=Hangul}|\\p{Script=Han}|\\S`, 'gu');
  let prev = '', prevHan = '', sokuon = false; // kana: the romaji before (for ー), a っ before (doubles a consonant)
  for (const m of text.matchAll(re)) {
    const s = m[0];
    let letters = '';
    if (/^[A-Za-z'À-ɏ]+$/.test(s)) {
      letters = latinLetters(s);
      letters = RESPELL[letters] ?? letters;
    }
    else if (KANA_ONLY.test(s)) {
      letters = kanaLetters(s, prev);
      if (sokuon && /^[^aeiou]/.test(letters)) letters = (letters.startsWith('ch') ? 't' : letters[0]) + letters;
      sokuon = isSokuon(s);
    }
    else if (/\p{Script=Hangul}/u.test(s)) letters = hangulSyllable(s) ?? '';
    // a number, read as sung, one unit, in the line's language (1番, 14天, 24시간, 22, 1999, 21st)
    else if (NUMBER.test(s)) {
      const [, digits, suffix] = s.match(NUMBER);
      if (suffix) letters = englishNumber(digits, true);
      else if (ja) letters = japaneseNumber(digits);
      else if (IS_HAN.test(text)) letters = [...numberHanzi(digits)].map((c) => (han(c) || '').toLowerCase().replace(/[^a-z']/g, '')).join('');
      else if (/\p{Script=Hangul}/u.test(text)) letters = koreanNumber(digits, text.slice(m.index + s.length));
      else {
        const l = latinLanguage(text) ?? lang;
        letters = l === 'spanish' ? spanishNumber(digits) : l === 'french' ? frenchNumber(digits) : englishNumber(digits);
      }
    }
    else if (/\p{Script=Han}/u.test(s)) {
      letters = s === '々' ? prevHan // the kanji before, again (時々)
        : ja ? kanjiLetters(text, m.index, ja) : (han(s) || '').toLowerCase().replace(/[^a-z']/g, '');
      prevHan = letters;
    }
    // bracketed (backing vocals): no letters for the aligner, but marked, so it still gets sweep time
    if (!KANA_ONLY.test(s)) sokuon = false;
    if (letters) prev = letters;
    if (letters && skip.some(([a, b]) => m.index >= a && m.index < b)) units.push({ from: m.index, to: m.index + s.length, letters: '', skipped: true });
    else units.push({ from: m.index, to: m.index + s.length, letters });
  }
  return units;
}
