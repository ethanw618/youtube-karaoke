import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MonoDetector } from '../src/audio/mono.js';

const SR = 48000;
let seed = 1;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const noise = n => Float32Array.from({ length: n }, rand);

function feed(det, seconds, makeLR) {
  for (let done = 0; done < seconds * SR; done += 128) {
    const [l, r] = makeLR(128);
    det.update(l, r);
  }
}
const same = n => { const a = noise(n); return [a, a]; };
const indep = n => [noise(n), noise(n)];
const silent = n => [new Float32Array(n), new Float32Array(n)];

test('identical noise for 3.5s → isMono', () => {
  const d = new MonoDetector({ sampleRate: SR });
  feed(d, 3.5, same);
  assert.equal(d.isMono, true);
});

test('identical noise for 2s is not enough', () => {
  const d = new MonoDetector({ sampleRate: SR });
  feed(d, 2, same);
  assert.equal(d.isMono, false);
});

test('independent noise → not mono', () => {
  const d = new MonoDetector({ sampleRate: SR });
  feed(d, 4, indep);
  assert.equal(d.isMono, false);
});

test('silence never flips to mono', () => {
  const d = new MonoDetector({ sampleRate: SR });
  feed(d, 5, silent);
  assert.equal(d.isMono, false);
});

test('stereo after mono flips back', () => {
  const d = new MonoDetector({ sampleRate: SR });
  feed(d, 3.5, same);
  assert.equal(d.isMono, true);
  feed(d, 0.6, indep);
  assert.equal(d.isMono, false);
});
