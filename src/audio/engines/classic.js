// Classic center-cancel vocal remover with the low end kept.
// Splits the stereo signal into mid (L+R)/2 and side (L-R)/2. The mid (where the lead vocal
// usually sits) is kept only below ~150 Hz, so bass and kick stay; the side is kept whole,
// so stereo-wide instruments aren't thinned around the crossover.
// Inline engine: runs on the audio thread, adds no delay.

import { createBiquad } from '../biquad.js';

const CROSSOVER_HZ = 150;
const Q = Math.SQRT1_2;

export function createEngine({ sampleRate }) {
  const lowMid = createBiquad('lowpass', CROSSOVER_HZ, Q, sampleRate);

  return {
    latencySamples: 0,
    /**
     * @param {Float32Array} inL @param {Float32Array} inR
     * @param {Float32Array} outL @param {Float32Array} outR
     * @param {{ strength: number }} params 0 = original, 1 = fully processed
     */
    process(inL, inR, outL, outR, params) {
      const s = Math.min(1, Math.max(0, params.strength));
      const dry = 1 - s;
      for (let i = 0; i < inL.length; i++) {
        const l = inL[i], r = inR[i];
        const low = lowMid.process((l + r) / 2);
        const side = (l - r) / 2;
        outL[i] = dry * l + s * (low + side);
        outR[i] = dry * r + s * (low - side);
      }
    },
  };
}
