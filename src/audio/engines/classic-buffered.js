// Test-only buffered engine: the classic algorithm run in a Worker with 1 s of declared delay.
// It exists to prove a buffered (AI-style) engine can be swapped in without touching anything else.

import { createEngine as createClassic } from './classic.js';

export function createEngine({ sampleRate }) {
  const classic = createClassic({ sampleRate });
  return {
    chunkSize: 8192,
    latencySamples: sampleRate,
    async processChunk({ left, right }, params) {
      const outL = new Float32Array(left.length);
      const outR = new Float32Array(right.length);
      classic.process(left, right, outL, outR, params);
      return { left: outL, right: outR };
    },
  };
}
