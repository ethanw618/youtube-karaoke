// Generates a simple stereo reverb impulse (decaying noise), so no audio files are needed.

/**
 * @param {BaseAudioContext} ctx
 * @returns {AudioBuffer}
 */
export function makeImpulse(ctx, seconds = 2, decay = 3) {
  const len = Math.round(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
  }
  return buf;
}
