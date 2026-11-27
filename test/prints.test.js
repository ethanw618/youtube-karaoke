import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PrintStream } from '../src/audio/ai/prints.js';

const SR = 16000;
const chunk = (sec, v = 0.1) => new Float32Array(Math.round(sec * SR)).fill(v);

test('2 s windows every second, carried across chunks that follow on', () => {
  const s = new PrintStream();
  const a = s.push(chunk(5.9), 1000);
  assert.deepEqual(a.map((w) => w.t), [0, 1, 2, 3]); // s after the chunk's start
  assert.ok(a.every((w) => w.audio.length === 2 * SR));
  // the next chunk starts where it ended: its first window starts in the one before
  const b = s.push(chunk(5.9, 0.2), 1000 + 5900);
  assert.equal(b[0].t, -1.9); // from 4 s into the first chunk
  assert.ok(Math.abs(b[0].audio[0] - 0.1) < 1e-6 && Math.abs(b[0].audio.at(-1) - 0.2) < 1e-6);
  assert.deepEqual(b.map((w) => +w.t.toFixed(1)), [-1.9, -0.9, 0.1, 1.1, 2.1, 3.1]);
});

test('after a gap (a seek, a pause), windows start afresh', () => {
  const s = new PrintStream();
  s.push(chunk(5.9), 0);
  const b = s.push(chunk(3), 60000);
  assert.deepEqual(b.map((w) => w.t), [0, 1]);
  assert.deepEqual(s.push(chunk(1), 120000), []);
});
