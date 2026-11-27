// Cantonese syllables (the reading table's jyutping, initials already respelled j→y, z→j, c→ch)
// spelled closer to what the forced aligner hears, which expects letters to sound as in most
// languages. Measured with dev/reading-check on 隔離 and 十分愛 (both sung in Cantonese): the
// reading race scored Mandarin above Cantonese on both (−1.65 vs −2.38; −2.10 vs −2.18); with these
// Cantonese scores −1.64 and −1.90, above Mandarin. Each one helped on its own.

const RULES = [
  [/aa/g, 'a'], // long a: 隔 gaak
  [/eoi/g, 'ui'], [/eon/g, 'un'], [/eot/g, 'ut'], // 去 heoi, 信 seon, 出 cheot
  [/eo/g, 'o'], [/oe/g, 'o'], // 香 hoeng
  [/ing$/, 'eng'], [/ik$/, 'ek'], // 星 sing, 食 sik: sung "seng", "sek"
  [/ung$/, 'ong'], [/uk$/, 'ok'], // 用 yung, 六 luk
  [/([aeiou])[ptk]$/, '$1'], // final p/t/k: barely sounded
  [/^([^aeiou]+)yu/, '$1u'], // 書 syu
];

/** @param {string|null} syllable @returns {string|null} */
export function cantoneseLetters(syllable) {
  if (!syllable) return syllable ?? null;
  return RULES.reduce((s, [re, to]) => s.replace(re, to), syllable);
}
