import { test } from 'node:test';
import assert from 'node:assert/strict';
import { romanizeLine } from '../src/lyrics/align/romanize.js';

const units = (text, opts) => romanizeLine(text, opts).map((u) => [text.slice(u.from, u.to), u.letters]);

test('Spanish and French words with accents stay whole', () => {
  assert.deepEqual(units('Corazón, niño'), [['Corazón', 'corazon'], [',', ''], ['niño', 'nino']]);
  assert.deepEqual(units("Où es-tu, ça va"), [['Où', 'ou'], ['es', 'es'], ['-', ''], ['tu', 'tu'], [',', ''], ['ça', 'ca'], ['va', 'va']]);
  assert.deepEqual(units("l'été"), [["l'été", "l'ete"]]);
});

test('letters that accents alone do not cover', () => {
  assert.deepEqual(units('cœur Straße æther'), [['cœur', 'coeur'], ['Straße', 'strasse'], ['æther', 'aether']]);
});

test('Japanese kana become romaji, one unit per sound', () => {
  assert.deepEqual(units('さくら'), [['さ', 'sa'], ['く', 'ku'], ['ら', 'ra']]);
  // small ya/yu/yo join the kana before them; katakana read like hiragana
  assert.deepEqual(units('きょう'), [['きょ', 'kyo'], ['う', 'u']]);
  assert.deepEqual(units('しゃちょう'), [['しゃ', 'sha'], ['ちょ', 'cho'], ['う', 'u']]);
  assert.deepEqual(units('ラブ'), [['ラ', 'ra'], ['ブ', 'bu']]);
  // ー holds the vowel before it; っ doubles the next consonant (no sound of its own)
  assert.deepEqual(units('ラーメン'), [['ラ', 'ra'], ['ー', 'a'], ['メ', 'me'], ['ン', 'n']]);
  assert.deepEqual(units('きっと'), [['き', 'ki'], ['っ', ''], ['と', 'tto']]);
  assert.deepEqual(units('ふぁ'), [['ふぁ', 'fa']]);
});

const JA = { 明: 'mei|akarui,akiraka,akeru', 君: 'kun|kimi', 名: 'mei|na,nanoru', 未: 'mi|imada', 来: 'rai|kuru,kitaru', 言: 'gen|koto,iu,kotoba', 心: 'shin|kokoro' };

test('kanji: the native reading alone, the Chinese-derived one in compounds', () => {
  assert.deepEqual(units('君の名は', { ja: JA }), [['君', 'kimi'], ['の', 'no'], ['名', 'na'], ['は', 'ha']]);
  assert.deepEqual(units('未来', { ja: JA }), [['未', 'mi'], ['来', 'rai']]);
  assert.deepEqual(units('心', { ja: JA }), [['心', 'kokoro']]);
});

test('kanji followed by kana endings: the reading without the ending written after it', () => {
  // 明るい: the native reading akarui, with "るい" written in kana after it → aka
  assert.deepEqual(units('明るい', { ja: JA }), [['明', 'aka'], ['る', 'ru'], ['い', 'i']]);
  assert.deepEqual(units('言う', { ja: JA }), [['言', 'i'], ['う', 'u']]);
});

const JA2 = { ...JA, 込: 'kou|komu,komeru', 見: 'ken|miru,miseru', 咲: 'shou|saku', 止: 'shi|tomaru,tomeru', 愛: 'ai|mederu,oshimu', 僕: 'boku|shimobe', 日: 'nichi|hi,ka', 明: 'mei|akarui,akiraka,akeru' };

test('inflected verbs and adjectives: the stem the written ending continues', () => {
  const read = (t) => romanizeLine(t, { ja: JA2 }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('込めて'), 'ko me te');
  assert.equal(read('見ていた'), 'mi te i ta');
  assert.equal(read('咲いた'), 'sa i ta');
  assert.equal(read('止まらない'), 'to ma ra na i');
  // a kanji before する forms is read the Chinese-derived way (愛してる: ai shi te ru)
  assert.equal(read('愛してる'), 'ai shi te ru');
});

test('common words the readings table cannot tell apart', () => {
  const read = (t) => romanizeLine(t, { ja: JA2 }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('僕らは'), 'boku ra ha');
  assert.equal(read('明日'), 'ashi ta');
});

test('before a particle a noun reading; before く an adjective stem; before い/っ/ん a verb stem', () => {
  const ja = { ...JA2, 中: 'chuu|naka,uchi,ataru', 光: 'kou|hikaru,hikari', 強: 'kyou|tsuyoi,shiiru', 咲: 'shou|saku,warau,saki', 書: 'sho|kaku' };
  const read = (t) => romanizeLine(t, { ja }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('光の中で'), 'hikari no naka de');
  assert.equal(read('強く'), 'tsuyo ku');
  assert.equal(read('咲いた'), 'sa i ta');
  assert.equal(read('書いて'), 'ka i te');
});

test('kanji together before a kana ending are a native word, read the native way', () => {
  const ja = { ...JA2, 指: 'shi|yubi,sasu', 切: 'setsu|kiru,kire,kiri', 上: 'jou|ue,kami,ageru,noboru', 運: 'un|hakobu', 命: 'mei|inochi', 大: 'tai|ookii', 心: 'shin|kokoro', 配: 'hai|kubaru' };
  const read = (t) => romanizeLine(t, { ja }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('指切り'), 'yubi ki ri');
  assert.equal(read('見上げる'), 'mi a ge ru');
  // before a particle, な, だ or する it stays a compound of Chinese-derived readings
  assert.equal(read('運命の'), 'un mei no');
  assert.equal(read('心配して'), 'shin hai shi te');
  assert.equal(read('運命だ'), 'un mei da');
});

test('Japanese digits are read, and a kanji after one is a counter', () => {
  const ja = { 番: 'ban|tsugai', 度: 'taku|tabi', 回: 'kai|mawaru' };
  const read = (t) => romanizeLine(t, { ja }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('1番'), 'ichi ban');
  assert.equal(read('3回'), 'san kai');
  assert.equal(read('何度も'), 'nan do mo');
});

test('words written with kanji for their sound', () => {
  const ja = { 可: 'ka|yoi,beshi', 愛: 'ai|mederu', 美: 'bi|utsukushii', 味: 'mi|aji' };
  const read = (t) => romanizeLine(t, { ja }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('可愛い'), 'ka wai i');
  assert.equal(read('美味しい'), 'o i shi i');
});

test('々 repeats the kanji before it', () => {
  const read = (t) => romanizeLine(t, { ja: { 時: 'ji|toki', 人: 'jin|hito' } }).map((u) => u.letters).filter(Boolean).join(' ');
  assert.equal(read('時々'), 'toki toki');
});

const ZH = { 零: 'ling', 一: 'yat', 二: 'yi', 四: 'sei', 五: 'ng', 十: 'sap', 百: 'baak', 天: 'tin', 年: 'nin' };
const zh = (t) => units(t, { han: (c) => ZH[c] || null });

test('numbers in Chinese lyrics are read as numbers, one unit for the whole number', () => {
  assert.deepEqual(zh('14天'), [['14', 'sapsei'], ['天', 'tin']]);
  assert.deepEqual(zh('24天')[0], ['24', 'yisapsei']);
  assert.deepEqual(zh('105天')[0], ['105', 'yatbaaklingng']);
  assert.deepEqual(zh('１４天')[0], ['１４', 'sapsei']); // full-width digits
  // four digits (a year) are read digit by digit
  assert.deepEqual(zh('2024年')[0], ['2024', 'yilingyisei']);
});

test('digits in a line without Chinese characters are not read the Chinese way', () => {
  assert.deepEqual(zh('22 days')[0], ['22', 'twentytwo']); // English, not 二十二
});

test('Japanese numbers of more than one digit', () => {
  assert.equal(romanizeLine('14日', { ja: { 日: 'nichi|hi,ka' } })[0].letters, 'juuyon');
});

const en = (t) => units(t, { han: (c) => ZH[c] || null }); // Latin lines get a Han reader too (main.js)

test('numbers in English lines are read as English words, one unit for the whole number', () => {
  assert.deepEqual(en('22 days'), [['22', 'twentytwo'], ['days', 'days']]);
  assert.deepEqual(en('99 problems')[0], ['99', 'ninetynine']);
  assert.deepEqual(en('7 years')[0], ['7', 'seven']);
  assert.deepEqual(en('13')[0], ['13', 'thirteen']);
  assert.deepEqual(en('100 times')[0], ['100', 'onehundred']);
  assert.deepEqual(en('365 days')[0], ['365', 'threehundredsixtyfive']);
  assert.deepEqual(en('24/7')[0], ['24', 'twentyfour']);
  assert.deepEqual(en('24/7')[2], ['7', 'seven']);
});

test('years are read as they are sung', () => {
  assert.equal(en('1999')[0][1], 'nineteenninetynine');
  assert.equal(en('2024')[0][1], 'twentytwentyfour');
  assert.equal(en('1905')[0][1], 'nineteenohfive');
  assert.equal(en('2000')[0][1], 'twothousand');
  assert.equal(en('2005')[0][1], 'twothousandfive');
  assert.equal(en('1900')[0][1], 'nineteenhundred');
});

test('ordinals: 1st, 2nd, 21st', () => {
  assert.deepEqual(en('my 1st love')[1], ['1st', 'first']);
  assert.equal(en('2nd')[0][1], 'second');
  assert.equal(en('21st century')[0][1], 'twentyfirst');
  assert.equal(en('the 12th')[1][1], 'twelfth');
});

test('digits in a Korean line are read the Korean way', () => {
  assert.deepEqual(units('3 사랑')[0], ['3', 'sam']);
});
