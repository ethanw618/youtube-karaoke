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
    async processChunk({ left, right }) {
      const { mixL, mixR, vocL, vocR } = await seg.processStride(left, right);
      return { left: mixL.map((x, i) => x - vocL[i]), right: mixR.map((x, i) => x - vocR[i]) };
    },
  };
}
