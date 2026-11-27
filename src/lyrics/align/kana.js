// Japanese kana → romaji (Hepburn), for the forced aligner. One unit per sound: a kana with the
// small ya/yu/yo or small vowel after it ("きょ" kyo, "ふぁ" fa), "ー" holding the vowel before.

const ROWS = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to', だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho', ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo', や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro', わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'o', ん: 'n', ゔ: 'vu',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa',
};
const SMALL_Y = 'ゃゅょ', SMALL_V = 'ぁぃぅぇぉゎ';
const SOKUON = 'っ', LONG = 'ー';

/** Katakana → hiragana (same sounds), other characters unchanged. */
const toHiragana = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** Matches one kana unit: a kana and a small kana joined to it, or ー. */
export const KANA_UNIT = '[\\p{Script=Hiragana}\\p{Script=Katakana}ー][ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]?';

/**
 * @param {string} unit one kana unit (see KANA_UNIT)
 * @param {string} prev romaji of the unit before (for ー)
 * @returns {string} romaji ('' for っ: it doubles the next consonant instead)
 */
export function kanaLetters(unit, prev = '') {
  const h = toHiragana(unit);
  if (h === LONG) return (prev.match(/[aeiou](?=[^aeiou]*$)/) || [''])[0];
  if (h === SOKUON) return '';
  const base = ROWS[h[0]] ?? '';
  if (h.length < 2) return base;
  const small = ROWS[h[1]] ?? '';
  if (SMALL_Y.includes(h[1])) {
    // き+ょ → kyo; し/ち/じ+ゃ → sha/cha/ja
    return /^(sh|ch|j)i$/.test(base) ? base.slice(0, -1) + small.slice(1) : base.slice(0, -1) + small;
  }
  if (SMALL_V.includes(h[1])) return base.slice(0, -1) + small; // ふ+ぁ → fa, て+ぃ → ti
  return base + small;
}

/** Whether a unit is っ (its consonant goes on the next unit). */
export const isSokuon = (unit) => toHiragana(unit) === SOKUON;
