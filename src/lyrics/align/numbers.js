// Numbers as they're sung, in each language the timing model reads, spelled for the aligner
// (a–z, words run together: one unit per number).

const HAN_DIGITS = '零一二三四五六七八九';
const byDigit = (d, names) => [...d].map((c) => names[c]).join('');
const longOrZeroLed = (d, max) => d.length > max || (d.length > 1 && d[0] === '0');

/**
 * A number as the Chinese characters it's read as: 14 十四, 24 二十四, 105 一百零五. Four digits or
 * more, or a leading 0, digit by digit (2024 二零二四, as years are read).
 */
export function numberHanzi(digits) {
  const d = digits.normalize('NFKC');
  if (longOrZeroLed(d, 3)) return byDigit(d, HAN_DIGITS);
  const n = Number(d);
  const under100 = (x, full) => {
    if (x < 10) return HAN_DIGITS[x];
    const [t, u] = [Math.floor(x / 10), x % 10];
    return (t === 1 && !full ? '' : HAN_DIGITS[t]) + '十' + (u ? HAN_DIGITS[u] : '');
  };
  if (n < 100) return under100(n, false);
  const rest = n % 100;
  return HAN_DIGITS[Math.floor(n / 100)] + '百' + (rest === 0 ? '' : rest < 10 ? '零' + HAN_DIGITS[rest] : under100(rest, true));
}

// ---- Japanese (sound changes like sanbyaku left out) ----
const JA = ['zero', 'ichi', 'ni', 'san', 'yon', 'go', 'roku', 'nana', 'hachi', 'kyuu'];

/** 14 juuyon, 100 hyaku, 2024 nisen nijuu yon; five digits or more, digit by digit. */
export function japaneseNumber(digits) {
  const d = digits.normalize('NFKC');
  if (longOrZeroLed(d, 4)) return byDigit(d, JA);
  const n = Number(d);
  if (n === 0) return JA[0];
  const place = (x, name) => (x ? (x > 1 ? JA[x] : '') + name : '');
  return place(Math.floor(n / 1000), 'sen') + place(Math.floor(n / 100) % 10, 'hyaku') +
    place(Math.floor(n / 10) % 10, 'juu') + (n % 10 ? JA[n % 10] : '');
}

// ---- Korean ----
const SINO = ['yeong', 'il', 'i', 'sam', 'sa', 'o', 'yuk', 'chil', 'pal', 'gu'];
const NATIVE = ['', 'hana', 'dul', 'set', 'net', 'daseot', 'yeoseot', 'ilgop', 'yeodeol', 'ahop'];
const NATIVE_TENS = ['', 'yeol', 'seumul', 'seoreun', 'maheun', 'swin', 'yesun', 'ilheun', 'yeodeun', 'aheun'];
const NATIVE_SHORT = { hana: 'han', dul: 'du', set: 'se', net: 'ne' }; // before a counting word
// counting words that take native numbers: age, o'clock (not 시간, hours), things, people…
const NATIVE_COUNTER = /^\s?(?:살|시(?!간)|개|명|마리|잔|번째|달|송이)/u;

/**
 * Sino-Korean (24 isipsa, 2024 icheonisipsa), or native before a counting word (3살 se sal,
 * 25살 seumuldaseot). @param {string} after the text right after the number
 */
export function koreanNumber(digits, after = '') {
  const d = digits.normalize('NFKC');
  const n = Number(d);
  if (n > 0 && n < 100 && NATIVE_COUNTER.test(after)) {
    const t = Math.floor(n / 10), u = n % 10;
    if (!u) return t === 2 ? 'seumu' : NATIVE_TENS[t];
    return NATIVE_TENS[t] + (NATIVE_SHORT[NATIVE[u]] ?? NATIVE[u]);
  }
  if (longOrZeroLed(d, 8)) return byDigit(d, SINO);
  if (n === 0) return SINO[0];
  const place = (x, name) => (x ? (x > 1 ? SINO[x] : '') + name : '');
  const under10000 = (x) => place(Math.floor(x / 1000), 'cheon') + place(Math.floor(x / 100) % 10, 'baek') +
    place(Math.floor(x / 10) % 10, 'sip') + (x % 10 ? SINO[x % 10] : '');
  const man = Math.floor(n / 10000);
  return (man ? (man > 1 ? under10000(man) : '') + 'man' : '') + under10000(n % 10000);
}

// ---- English ----
const EN = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_ORDINAL = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

/**
 * 22 twenty two; four digits as a year (1999 nineteen ninety nine, 1905 nineteen oh five, 2005 two
 * thousand five); `ordinal`: 21st twenty first.
 */
export function englishNumber(digits, ordinal = false) {
  const d = digits.normalize('NFKC');
  const under100 = (n) => (n < 20 ? [EN[n]] : [EN_TENS[Math.floor(n / 10)], ...(n % 10 ? [EN[n % 10]] : [])]);
  const under1000 = (n) => (n < 100 ? under100(n) : [EN[Math.floor(n / 100)], 'hundred', ...(n % 100 ? under100(n % 100) : [])]);
  const n = Number(d);
  let words;
  if (longOrZeroLed(d, 4)) words = [...d].map((c) => (c === '0' ? 'oh' : EN[c]));
  else if (d.length < 4) words = under1000(n);
  else if (n % 1000 === 0 || (n >= 2000 && n < 2010)) words = [EN[Math.floor(n / 1000)], 'thousand', ...(n % 1000 ? [EN[n % 10]] : [])];
  else if (n % 100 === 0) words = [...under100(n / 100), 'hundred'];
  else words = [...under100(Math.floor(n / 100)), ...(n % 100 < 10 ? ['oh', EN[n % 100]] : under100(n % 100))];
  if (ordinal) {
    const last = words.pop();
    words.push(EN_ORDINAL[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`));
  }
  return words.join('');
}

// ---- Spanish ----
const ES = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce',
  'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidos',
  'veintitres', 'veinticuatro', 'veinticinco', 'veintiseis', 'veintisiete', 'veintiocho', 'veintinueve'];
const ES_TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const ES_HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos',
  'setecientos', 'ochocientos', 'novecientos'];

/** 22 veintidós, 31 treinta y uno, 100 cien, 1999 mil novecientos noventa y nueve. */
export function spanishNumber(digits) {
  const d = digits.normalize('NFKC');
  if (longOrZeroLed(d, 6)) return byDigit(d, ES);
  const es = (n) => {
    if (n < 30) return ES[n];
    if (n < 100) return ES_TENS[Math.floor(n / 10)] + (n % 10 ? 'y' + ES[n % 10] : '');
    if (n < 1000) return n === 100 ? 'cien' : ES_HUNDREDS[Math.floor(n / 100)] + (n % 100 ? es(n % 100) : '');
    const th = Math.floor(n / 1000);
    return (th === 1 ? '' : es(th)) + 'mil' + (n % 1000 ? es(n % 1000) : '');
  };
  return es(Number(d));
}

// ---- French ----
const FR = ['zero', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze',
  'treize', 'quatorze', 'quinze', 'seize', 'dixsept', 'dixhuit', 'dixneuf'];
const FR_TENS = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];

/** 21 vingt et un, 71 soixante et onze, 80 quatre-vingts, 99 quatre-vingt-dix-neuf, 200 deux cents. */
export function frenchNumber(digits) {
  const d = digits.normalize('NFKC');
  if (longOrZeroLed(d, 6)) return byDigit(d, FR);
  const fr = (n) => {
    if (n < 20) return FR[n];
    if (n < 70) return FR_TENS[Math.floor(n / 10)] + (n % 10 === 1 ? 'etun' : n % 10 ? FR[n % 10] : '');
    if (n < 80) return 'soixante' + (n === 71 ? 'etonze' : FR[n - 60]);
    if (n < 100) return 'quatrevingt' + (n === 80 ? 's' : FR[n - 80]);
    if (n < 1000) {
      const h = Math.floor(n / 100), rest = n % 100;
      return (h > 1 ? FR[h] : '') + 'cent' + (rest ? fr(rest) : h > 1 ? 's' : '');
    }
    const th = Math.floor(n / 1000);
    return (th > 1 ? fr(th) : '') + 'mille' + (n % 1000 ? fr(n % 1000) : '');
  };
  return fr(Number(d));
}

// ---- which language a line of Latin script is in ----
const MARKERS = {
  spanish: new Set(('el los las del que y en una es mi mis tu te se lo por con para como pero mas más yo eres soy ' +
    'estoy quiero amor corazón corazon todo nada siempre nunca cuando donde porque sin hoy noche vida tengo').split(' ')),
  french: new Set(('le les des du et je il elle qui ne pas est une mon ma mes ton ta moi toi dans pour avec sur ' +
    'mais oui nous vous suis c j t qu toujours jamais amour coeur cœur vie nuit fois').split(' ')),
  english: new Set(("the and you i me my to is it that of your love baby don't i'm can't we be all on so for what " +
    'just like know never days').split(' ')),
};
const ACCENTS = { spanish: /[ñ¿¡]/u, french: /[çèêàùûœâîôëï]/u };

/** 'spanish', 'french' or 'english' by a line's common words and accents; null if it can't tell. */
export function latinLanguage(text) {
  const words = String(text).toLowerCase().match(/[\p{L}]+(?:'[\p{L}]+)?|[\p{L}]+/gu) || [];
  const parts = words.flatMap((w) => (/'/.test(w) && !/^(?:don|can|won|isn|ain)'t$|^i'm$/.test(w) ? w.split("'") : [w]));
  const score = {};
  for (const [lang, set] of Object.entries(MARKERS)) {
    score[lang] = parts.filter((w) => set.has(w)).length + (ACCENTS[lang]?.test(text) ? 2 : 0);
  }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  return ranked[0][1] > 0 && ranked[0][1] > ranked[1][1] ? ranked[0][0] : null;
}
