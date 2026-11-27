import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxTokensFor, isLoop, collapseRepeats } from '../src/audio/whisper-loop.js';

const LOOP = Array(40).fill('오늘 밤에는').join(' '); // made-up phrase, repeated as Whisper does

test('a chunk may produce tokens in proportion to its length, within limits', () => {
  assert.equal(maxTokensFor(5.85), 133);
  assert.equal(maxTokensFor(0), 16);
  assert.equal(maxTokensFor(60), 444);
});

test('a transcript is a loop when it runs to the token cap or is faster than anyone sings', () => {
  assert.equal(isLoop({ text: LOOP, sec: 3.9 }), true); // 160 syllables in 3.9 s
  assert.equal(isLoop({ text: 'short words', sec: 3.9, tokens: 92, cap: 94 }), true); // hit the cap
  assert.equal(isLoop({ text: '오늘 밤 강 위로 불빛이 반짝여', sec: 3.9, tokens: 20, cap: 94 }), false);
  assert.equal(isLoop({ text: 'na na na na na na na na', sec: 3 }), false); // sung repeats are fine
  assert.equal(isLoop({ text: 'The city lights are glowing on the river tonight.', sec: 2.4 }), false);
});

test("a loop's repeats are cut to two; other words are kept", () => {
  assert.equal(collapseRepeats(`${LOOP} 반짝여`), '오늘 밤에는 오늘 밤에는 반짝여');
  assert.equal(collapseRepeats('hold me hold me hold me hold me now'), 'hold me hold me now');
  assert.equal(collapseRepeats('one two one two three'), 'one two one two three');
});
