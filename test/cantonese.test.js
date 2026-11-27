import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cantoneseLetters } from '../src/lyrics/align/cantonese.js';

// the reading table's syllables (jyutping, initials already j→y, z→j, c→ch) respelled closer to
// what the aligner hears: measured on 隔離 and 十分愛, Cantonese then scores above Mandarin
test('Cantonese syllables respelled as the aligner hears them', () => {
  const cases = { gaak: 'ga', heoi: 'hui', cheot: 'chu', seon: 'sun', hoeng: 'hong', sing: 'seng', sik: 'se',
    yung: 'yong', luk: 'lo', syu: 'su', ngo: 'ngo', sam: 'sam', nei: 'nei', faat: 'fa' };
  for (const [from, to] of Object.entries(cases)) assert.equal(cantoneseLetters(from), to, from);
  assert.equal(cantoneseLetters(null), null);
});
