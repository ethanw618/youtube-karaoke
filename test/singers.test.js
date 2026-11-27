import { test } from 'node:test';
import assert from 'node:assert/strict';
import { singerMarks } from '../src/lyrics/singers.js';

const L = (...texts) => texts.map((text, i) => ({ start: i * 4, end: i * 4 + 4, text, breakBefore: false }));
const run = (lines, artist) => singerMarks(lines, artist).map((l) => [l.text, l.singer ?? null]);

test('男/女/合 marks set the singer until the next mark, and are taken out of the text', () => {
  assert.deepEqual(run(L('男：天光了', '還未走', '女:你聽我講', '合：一起唱')), [
    ['天光了', 'male'], ['還未走', 'male'], ['你聽我講', 'female'], ['一起唱', 'both'],
  ]);
  assert.deepEqual(run(L('（男）天光了', '【女】你聽我講')), [['天光了', 'male'], ['你聽我講', 'female']]);
});

test("singers named in the artist credit mark their lines; the first named is the first voice", () => {
  const lines = L('Jace: hold on', 'still here', 'Terence: let go', 'Both: together');
  assert.deepEqual(run(lines, 'Jace Chan & Terence Lam'), [
    ['hold on', 'voice1'], ['still here', 'voice1'], ['let go', 'voice2'], ['together', 'both'],
  ]);
});

test('lyrics without marks are left as they are', () => {
  const lines = L('Note: this is sung', 'Hello: world');
  assert.deepEqual(run(lines, 'Someone'), [['Note: this is sung', null], ['Hello: world', null]]);
  assert.equal(singerMarks(lines, 'Someone')[0], lines[0]); // untouched lines are the same objects
});

test('word timings move with the text when a mark is taken out', () => {
  const line = { start: 0, end: 4, text: '女：你聽我講', breakBefore: false,
    words: [{ start: 0, end: 1, from: 0, to: 4 }, { start: 1, end: 4, from: 4, to: 6 }] };
  const [out] = singerMarks([line]);
  assert.equal(out.text, '你聽我講');
  assert.deepEqual(out.words.map((w) => [w.from, w.to]), [[0, 2], [2, 4]]);
});
