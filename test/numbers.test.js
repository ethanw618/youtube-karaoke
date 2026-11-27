import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spanishNumber, frenchNumber, koreanNumber, japaneseNumber, latinLanguage } from '../src/lyrics/align/numbers.js';
import { romanizeLine } from '../src/lyrics/align/romanize.js';

test('Spanish numbers', () => {
  assert.equal(spanishNumber('1'), 'uno');
  assert.equal(spanishNumber('16'), 'dieciseis');
  assert.equal(spanishNumber('22'), 'veintidos');
  assert.equal(spanishNumber('31'), 'treintayuno');
  assert.equal(spanishNumber('100'), 'cien');
  assert.equal(spanishNumber('105'), 'cientocinco');
  assert.equal(spanishNumber('500'), 'quinientos');
  assert.equal(spanishNumber('1999'), 'milnovecientosnoventaynueve');
  assert.equal(spanishNumber('2024'), 'dosmilveinticuatro');
});

test('French numbers', () => {
  assert.equal(frenchNumber('1'), 'un');
  assert.equal(frenchNumber('17'), 'dixsept');
  assert.equal(frenchNumber('21'), 'vingtetun');
  assert.equal(frenchNumber('22'), 'vingtdeux');
  assert.equal(frenchNumber('71'), 'soixanteetonze');
  assert.equal(frenchNumber('80'), 'quatrevingts');
  assert.equal(frenchNumber('99'), 'quatrevingtdixneuf');
  assert.equal(frenchNumber('200'), 'deuxcents');
  assert.equal(frenchNumber('201'), 'deuxcentun');
  assert.equal(frenchNumber('1999'), 'milleneufcentquatrevingtdixneuf');
});

test('Korean numbers: Sino-Korean, native before counting words', () => {
  assert.equal(koreanNumber('24', '시간'), 'isipsa'); // 24시간: hours as a span, Sino-Korean
  assert.equal(koreanNumber('100', '번'), 'baek');
  assert.equal(koreanNumber('2024', '년'), 'icheonisipsa');
  assert.equal(koreanNumber('10000', ''), 'man');
  assert.equal(koreanNumber('3', '살'), 'se'); // age: native, the short form before a counter
  assert.equal(koreanNumber('2', '시'), 'du'); // o'clock: native
  assert.equal(koreanNumber('20', '살'), 'seumu');
  assert.equal(koreanNumber('25', '살'), 'seumuldaseot');
});

test('Japanese numbers, years too', () => {
  assert.equal(japaneseNumber('14'), 'juuyon');
  assert.equal(japaneseNumber('100'), 'hyaku');
  assert.equal(japaneseNumber('1000'), 'sen');
  assert.equal(japaneseNumber('2024'), 'nisennijuuyon');
});

test('the language of a Latin-script line, by its common words and accents', () => {
  assert.equal(latinLanguage('Tengo 2 corazones y una canción'), 'spanish');
  assert.equal(latinLanguage("Je t'aime, mon amour, c'est la vie"), 'french');
  assert.equal(latinLanguage('I love you and you love me'), 'english');
  assert.equal(latinLanguage('oh oh oh'), null);
});

test('numbers in a line are read in its language, else the song’s', () => {
  const read = (t, lang) => romanizeLine(t, { lang })[0].letters;
  assert.equal(read('2 corazones y una canción'), 'dos');
  assert.equal(read("3 fois je t'ai dit"), 'trois');
  assert.equal(read('22 days and nights'), 'twentytwo');
  assert.equal(read('22', 'spanish'), 'veintidos'); // nothing to tell by in the line: the song's
  assert.equal(read('24시간 너만'), 'isipsa');
  assert.equal(read('3살 때'), 'se');
});
