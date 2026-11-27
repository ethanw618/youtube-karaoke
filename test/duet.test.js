import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitDuetLine, otherSinger, singerLabel, cjkLyrics } from '../src/lyrics/duet.js';

const W = (start, end, from, to, overlap) => ({ start, end, from, to, ...(overlap ? { bracket: true, overlap: true } : {}) });

test('a line with a bracketed part sung over it becomes two parts, one per singer', () => {
  // "abc (xy)": main a b c at 0–3 s; the other singer's x y at 1–3 s
  const line = { start: 0, end: 3, text: 'abc (xy)', singer: 'high',
    words: [W(0, 1, 0, 1), W(1, 2, 1, 2), W(2, 3, 2, 3), W(1, 2, 4, 6, 1), W(2, 3, 6, 8, 1)] };
  const p = splitDuetLine(line);
  assert.equal(p.main.text, 'abc');
  assert.deepEqual(p.main.words.map((w) => [w.from, w.to]), [[0, 1], [1, 2], [2, 3]]);
  assert.equal(p.main.singer, 'high');
  assert.equal(p.other.text, 'xy');
  assert.deepEqual(p.other.words.map((w) => [w.from, w.to, w.start]), [[0, 1, 1], [1, 2, 2]]);
  assert.equal(p.other.singer, 'low');
  assert.deepEqual([p.other.start, p.other.end], [1, 3]);
  // a bracket in the middle: the main text closes up around it
  const mid = { start: 0, end: 4, text: 'ab (x) cd', singer: 'male',
    words: [W(0, 1, 0, 1), W(1, 2, 1, 2), W(1, 2, 3, 6, 1), W(2, 3, 7, 8), W(3, 4, 8, 9)] };
  const q = splitDuetLine(mid);
  assert.equal(q.main.text, 'ab cd');
  assert.deepEqual(q.main.words.map((w) => q.main.text.slice(w.from, w.to)), ['a', 'b', 'c', 'd']);
  assert.equal(q.other.text, 'x');
  assert.equal(q.other.singer, 'female');
  // no part sung over it: not split
  assert.equal(splitDuetLine({ start: 0, end: 1, text: 'abc', words: [W(0, 1, 0, 3)] }), null);
});

test('the other singer, and the KTV label for each', () => {
  assert.equal(otherSinger('male'), 'female');
  assert.equal(otherSinger('voice2'), 'voice1');
  assert.equal(otherSinger('both'), null);
  assert.equal(singerLabel('low'), '男');
  assert.equal(singerLabel('female'), '女');
  assert.equal(singerLabel('both'), '合');
  assert.equal(singerLabel('voice1', 'Jace'), 'Jace');
  assert.equal(singerLabel(null), null);
  assert.equal(singerLabel('low', null, false), 'M');
  assert.equal(singerLabel('both', null, false), 'Both');
  assert.equal(singerLabel('voice1', 'Jace', false), 'Jace');
});

test('tells CJK lyrics from others by their text', () => {
  assert.equal(cjkLyrics([{ text: 'made up line' }, { text: '晚風' }]), true);
  // one stray line (a credit) in an English song isn't enough
  assert.equal(cjkLyrics([...Array.from({ length: 9 }, (_, i) => ({ text: `made up line ${i}` })), { text: '(feat. 某人)' }]), false);
  assert.equal(cjkLyrics([{ text: '♪' }, { text: '' }]), false);
  assert.equal(cjkLyrics([{ text: 'made up line' }, { text: 'another one' }]), false);
  assert.equal(cjkLyrics([]), false);
});
