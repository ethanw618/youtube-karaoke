// Runs the HT-Demucs vocals model on one segment: resample to 44.1 kHz, STFT, model, iSTFT,
// resample back. Returns only the vocals; the engine subtracts them from the mix.

import { demucsStft, demucsIstft, resample } from './dsp.js';
import { CPU_NODES } from './cpu-nodes.js';

export const MODEL_RATE = 44100;
export const MODEL_SAMPLES = 343980;
const BINS = 2048, FRAMES = 336;
const VOCALS = 3;

/** Segment length at `sampleRate` that matches the model's 343,980 samples at 44.1 kHz. */
export const segmentSamplesAt = (sampleRate) => Math.round((MODEL_SAMPLES * sampleRate) / MODEL_RATE);

/**
 * @param {{ ort: any, modelBuffer: ArrayBuffer, sampleRate: number }} opts
 * @returns {Promise<{ separate(l: Float32Array, r: Float32Array): Promise<{ left: Float32Array, right: Float32Array }> }>}
 */
export async function createSeparator({ ort, modelBuffer, sampleRate }) {
  const session = await ort.InferenceSession.create(modelBuffer, {
    executionProviders: [{ name: 'webgpu', forceCpuNodeNames: CPU_NODES }],
    graphOptimizationLevel: 'all',
  });
  const segLen = segmentSamplesAt(sampleRate);
  const toModel = (x) => (sampleRate === MODEL_RATE ? x : resample(x, sampleRate, MODEL_RATE, MODEL_SAMPLES));
  const fromModel = (x) => (sampleRate === MODEL_RATE ? x : resample(x, MODEL_RATE, sampleRate, segLen));

  return {
    async separate(l, r) {
      const l44 = toModel(l), r44 = toModel(r);
      const mix = new Float32Array(2 * MODEL_SAMPLES);
      mix.set(l44, 0); mix.set(r44, MODEL_SAMPLES);
      const mag = demucsStft(l44, r44);
      const [mixName, magName] = session.inputNames.includes('mix')
        ? ['mix', 'mag'] : session.inputNames;
      const results = await session.run({
        [mixName]: new ort.Tensor('float32', mix, [1, 2, MODEL_SAMPLES]),
        [magName]: new ort.Tensor('float32', mag, [1, 4, BINS, FRAMES]),
      });

      // Pick outputs by shape (names differ between exports).
      let freq = null, time = null;
      for (const name of session.outputNames) {
        const t = results[name];
        if (t.dims.length === 5) freq = t.data;
        else if (t.dims.length === 4) time = t.data;
      }
      if (!freq || !time) throw new Error('unexpected model outputs');

      const stemSize = 4 * BINS * FRAMES;
      const spec = freq.subarray(VOCALS * stemSize, (VOCALS + 1) * stemSize);
      const fromSpec = demucsIstft(spec);
      const tOff = VOCALS * 2 * MODEL_SAMPLES;
      const vl = new Float32Array(MODEL_SAMPLES), vr = new Float32Array(MODEL_SAMPLES);
      for (let i = 0; i < MODEL_SAMPLES; i++) {
        vl[i] = time[tOff + i] + fromSpec.left[i];
        vr[i] = time[tOff + MODEL_SAMPLES + i] + fromSpec.right[i];
      }
      for (const name of session.outputNames) results[name].dispose?.();
      return { left: fromModel(vl), right: fromModel(vr) };
    },
  };
}
