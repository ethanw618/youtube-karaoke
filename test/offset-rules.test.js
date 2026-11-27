import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAutoOffset, applyManualOffset, manualOffsetFor } from '../src/shared/offset-rules.js';

test('a manual offset saved by an older version (no base) is dropped at the next lock', () => {
  // real case: auto 25.9 already saved by the old code, manual −10.5 made against a wrong 39.3
  const next = applyAutoOffset({ lyricsId: 1, offset: -10.5, autoOffset: 25.9, offsetMigrated: true }, 25.9);
  assert.deepEqual(next, { lyricsId: 1, offset: 0, offsetBase: null, autoOffset: 25.9 });
});

test('a lock more than 1 s from the base drops the fine-tune', () => {
  const saved = applyManualOffset({ autoOffset: 25.9 }, 0.5, 25.9);
  const next = applyAutoOffset(saved, 20.98);
  assert.equal(next.offset, 0);
  assert.equal(next.autoOffset, 20.98);
});

test('refinements near the base keep the fine-tune; drifting away from it in small steps does not', () => {
  let saved = applyManualOffset({ autoOffset: 21 }, 0.5, 21);
  saved = applyAutoOffset(saved, 21.4);
  assert.equal(saved.offset, 0.5);
  saved = applyAutoOffset(saved, 21.8);
  assert.equal(saved.offset, 0.5);
  saved = applyAutoOffset(saved, 22.2); // 1.2 s from where the fine-tune was made
  assert.equal(saved.offset, 0);
});

test('a manual offset made with auto-sync off is dropped when auto-sync locks', () => {
  const saved = applyManualOffset({}, 24, null);
  assert.equal(applyAutoOffset(saved, 21).offset, 0);
});

test('a fine-tune applies to AI-timed lyrics only if it was made at about the shift the AI hears', () => {
  // made with no shift to go by (an old -9.5 s nudge): not applied over the AI's timing
  assert.equal(manualOffsetFor(-9.5, null, 0.62), 0);
  // made at a shift 3 s from what the AI hears: not applied
  assert.equal(manualOffsetFor(0.5, 3.6, 0.62), 0);
  // made at about this shift: a fine-tune of it, applied
  assert.equal(manualOffsetFor(0.3, 0.4, 0.62), 0.3);
  // the AI hasn't placed the song yet: as saved
  assert.equal(manualOffsetFor(-9.5, null, null), -9.5);
});

import { savedOffsetHolds } from '../src/shared/offset-rules.js';

test('a lock records what found it: the AI timing, or loudness', () => {
  assert.equal(applyAutoOffset({}, -5.7, 'ai').autoBy, 'ai');
  assert.equal(applyAutoOffset({ autoBy: 'ai' }, 22.2, 'loudness').autoBy, 'loudness');
});

test("a saved shift found by loudness, or saved by an older version, holds only until the AI times a line", () => {
  // 1st of tha Month: loudness saved +22.2 s; the AI's first line said −5.7
  assert.equal(savedOffsetHolds('loudness', 0), true);
  assert.equal(savedOffsetHolds('loudness', 1), false);
  assert.equal(savedOffsetHolds(undefined, 1), false);
  assert.equal(savedOffsetHolds('ai', 1), true); // two lines agreed on it once
});
