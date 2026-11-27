import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LanguageVote, languageProbs } from '../src/audio/language-vote.js';

test("Whisper's language guess: a softmax over the language tokens only", () => {
  const logits = new Float32Array(10);
  logits[3] = 5; logits[4] = 3; logits[5] = 1; logits[9] = 50; // 9 isn't a language token
  const p = languageProbs(logits, { '<|en|>': 3, '<|zh|>': 4, '<|ko|>': 5 });
  assert.deepEqual([...p.keys()], ['en', 'zh', 'ko']);
  assert.ok(Math.abs([...p.values()].reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(p.get('en') > p.get('zh') && p.get('zh') > p.get('ko'));
});

test('the language settles once one clearly leads over a few chunks, not on one guess', () => {
  const v = new LanguageVote('song');
  assert.equal(v.best, null);
  v.add({ en: 0.6, zh: 0.4 }); // a held note guessed as English
  assert.equal(v.best, 'en'); // the leader so far is used meanwhile
  assert.equal(v.settled, null);
  v.add({ zh: 0.9, en: 0.1 });
  assert.equal(v.settled, null); // two chunks: too few
  v.add({ zh: 0.85, en: 0.15 });
  assert.equal(v.settled, 'zh'); // 2.15 against 0.85 over 3 chunks
  v.add({ en: 1 });
  assert.equal(v.best, 'zh'); // settled: later guesses don't move it
});

test('an unclear song settles on the leader after 8 chunks', () => {
  const v = new LanguageVote();
  for (let i = 0; i < 7; i++) v.add(new Map([['es', 0.4], ['pt', 0.35], ['en', 0.25]]));
  assert.equal(v.settled, null);
  v.add(new Map([['es', 0.4], ['pt', 0.35]]));
  assert.equal(v.settled, 'es');
});
