import { test } from 'node:test';
import assert from 'node:assert/strict';
import { underrunWatch } from '../src/audio/underrun-watch.js';

test('underrunWatch: 3 underruns within 20 s trips fallback', () => {
  const w = underrunWatch({ limit: 3, windowSec: 20 });
  assert.equal(w.report(100), false);
  assert.equal(w.report(105), false);
  assert.equal(w.report(118), true);
});

test('underrunWatch: underruns spread out do not trip', () => {
  const w = underrunWatch({ limit: 3, windowSec: 20 });
  assert.equal(w.report(0), false);
  assert.equal(w.report(15), false);
  assert.equal(w.report(30), false);
  assert.equal(w.report(45), false);
});
