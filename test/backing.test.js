import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineSegments } from '../src/lyrics/backing.js';

const parts = (text) => lineSegments(text).map((s) => [text.slice(s.from, s.to), s.backing]);

test('a line splits into the main part and bracketed backing parts', () => {
  assert.deepEqual(parts('Hold me (hold me) tonight'), [['Hold me ', false], ['(hold me)', true], [' tonight', false]]);
  assert.deepEqual(parts('我愛你（愛你）'), [['我愛你', false], ['（愛你）', true]]);
  assert.deepEqual(parts('(ooh)'), [['(ooh)', true]]);
  assert.deepEqual(parts('no brackets'), [['no brackets', false]]);
});

test('an unclosed bracket is not backing', () => {
  assert.deepEqual(parts('wait (for it'), [['wait (for it', false]]);
});
