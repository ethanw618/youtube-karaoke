// Loudness envelope of the separated vocals: one RMS value per full frame of the mono sum.

/** @returns {Float32Array} length floor(l.length / frameSamples) */
export function rmsEnvelope(l, r, frameSamples) {
  const frames = Math.floor(l.length / frameSamples);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * frameSamples, end = i + frameSamples; i < end; i++) {
      const m = (l[i] + r[i]) / 2;
      sum += m * m;
    }
    out[f] = Math.sqrt(sum / frameSamples);
  }
  return out;
}
