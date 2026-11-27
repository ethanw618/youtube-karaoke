// A small buffered engine for testing engine-worker.js: the real overlap-add segmenter around a
// "separation" that calls half of everything the vocals.
import { OverlapSegmenter } from '../../src/audio/ai/segmenter.js';

export async function createEngine({ sampleRate }) {
  const segmentSize = 400, overlap = 100;
  const separate = async (l, r) => ({ left: l.map((x) => x / 2), right: r.map((x) => x / 2) });
  const make = () => new OverlapSegmenter({ segmentSize, overlap, separate });
  let seg = make();
  return {
    chunkSize: segmentSize - overlap, latencySamples: segmentSize - overlap + 200, outputDelaySamples: overlap,
    sampleRate,
    reset() { seg = make(); },
    preSeparator() { const s = make(); return { stride: s.stride, overlap, step: (l, r) => s.processStride(l, r) }; },
    // what the lyrics timing hears: the vocals' mean level per 100-sample frame, and the singing itself
    analyze(vocL) {
      const values = [];
      for (let f = 0; f + 100 <= vocL.length; f += 100) values.push(vocL.subarray(f, f + 100).reduce((a, b) => a + b, 0) / 100);
      return { envelope: { frameSec: 0.1, values }, speech: vocL.slice(), speechRate: sampleRate, speechSpan: null, speechVoicedSec: values.length * 0.1 };
    },
    async processChunk({ left, right }) {
      const { mixL, mixR, vocL, vocR } = await seg.processStride(left, right);
      return { left: mixL.map((x, i) => x - vocL[i]), right: mixR.map((x, i) => x - vocR[i]) };
    },
  };
}
