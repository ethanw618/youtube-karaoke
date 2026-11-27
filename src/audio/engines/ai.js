// Buffered AI engine: HT-Demucs vocals on the GPU via onnxruntime-web, streamed with overlap-add.
// Output = mix − strength × vocals (the original mix keeps full quality; only the vocals are
// estimated), plus a vocal-loudness envelope used for lyrics auto-sync. The vocals go along with
// each chunk, so the audio thread can re-mix them at the voice level set when the chunk plays.

import { OverlapSegmenter } from '../ai/segmenter.js';
import { rmsEnvelope } from '../ai/envelope.js';
import { voiceFrames } from '../ai/pitch.js';
import { segmentSamplesAt } from '../ai/htdemucs.js';

export const MODEL_URL =
  'https://huggingface.co/monteslu/htdemucs-ft-webgpu/resolve/main/htdemucs_ft_vocals_safe16.onnx';
const ENVELOPE_FRAME_SEC = 0.05;
const MIN_MARGIN_SEC = 2;
// Vocals are passed on (for lyrics timing and transcription) only for chunks with some singing;
// the transcriber asks for more (see offscreen.js).
const VOICED_RMS = 0.01, MIN_VOICED_SEC = 0.3;

async function loadOrt() {
  const base = new URL('../../../vendor/onnxruntime-web/', import.meta.url).href;
  const ort = await import(`${base}ort.webgpu.bundle.min.mjs`);
  ort.env.wasm.wasmPaths = base;
  ort.env.wasm.numThreads = 1; // no cross-origin isolation in the extension
  ort.env.logLevel = 'error'; // its graph-optimization notices are harmless but noisy
  return ort;
}

async function defaultFetchModel(url, opts) {
  const { fetchModel } = await import('../ai/model-store.js');
  return fetchModel(url, opts);
}

async function defaultCreateSeparator(opts) {
  const { createSeparator } = await import('../ai/htdemucs.js');
  return createSeparator(opts);
}

/**
 * @param {{ sampleRate: number, extraLatencySec?: number,
 *   onProgress?: (p: { phase: 'download'|'init', fraction: number }) => void,
 *   deps?: { loadOrt?, fetchModel?, createSeparator?, now? } }} opts
 *   extraLatencySec: more head start than separation needs (the lyrics-timing model hears the
 *   vocals that much longer before they play)
 */
export async function createEngine({ sampleRate, extraLatencySec = 0, onProgress = () => {}, deps = {} }) {
  const d = {
    loadOrt, fetchModel: defaultFetchModel, createSeparator: defaultCreateSeparator,
    now: () => performance.now(), ...deps,
  };
  const segmentSize = segmentSamplesAt(sampleRate);
  const overlap = Math.round(segmentSize / 4);

  onProgress({ phase: 'download', fraction: 0 });
  const ort = await d.loadOrt();
  const modelBuffer = await d.fetchModel(MODEL_URL, {
    onProgress: (fraction) => onProgress({ phase: 'download', fraction }),
  });
  onProgress({ phase: 'init', fraction: 0 });
  const separator = await d.createSeparator({ ort, modelBuffer, sampleRate });

  // Warm-up: two silent segments. The first includes GPU shader compilation, so only the second
  // is timed; it decides the safety margin (and whether we can keep up).
  const silent = () => new Float32Array(segmentSize);
  await separator.separate(silent(), silent());
  const t0 = d.now();
  await separator.separate(silent(), silent());
  const warmupSeconds = (d.now() - t0) / 1000;
  onProgress({ phase: 'init', fraction: 1 });

  const makeSegmenter = () => new OverlapSegmenter({ segmentSize, overlap, separate: (l, r) => separator.separate(l, r) });
  let segmenter = makeSegmenter();
  const stride = segmenter.stride;
  if (warmupSeconds > 0.8 * (stride / sampleRate)) throw new Error('too slow');
  const latencySamples = stride + Math.round((Math.max(MIN_MARGIN_SEC, 2 * warmupSeconds) + extraLatencySec) * sampleRate);
  const frameSamples = Math.round(ENVELOPE_FRAME_SEC * sampleRate);

  return {
    chunkSize: stride,
    latencySamples,
    outputDelaySamples: overlap,
    warmupSeconds,
    /**
     * A separate stream through the same model, for a queued song's start captured ahead of time
     * (engine-worker.js 'pre'): step(l, r) takes `stride` samples and gives `stride` back, `overlap`
     * later, as mix and vocals.
     */
    preSeparator() {
      const seg = makeSegmenter();
      return { stride, overlap, step: (l, r) => seg.processStride(l, r) };
    },
    /** Forget buffered audio (after a flush), so nothing from before leaks into the next output. */
    reset() {
      segmenter = makeSegmenter();
    },
    async processChunk({ left, right }, params) {
      const s = Math.min(1, Math.max(0, params?.strength ?? 1));
      const { mixL, mixR, vocL, vocR } = await segmenter.processStride(left, right);
      const outL = new Float32Array(stride), outR = new Float32Array(stride);
      for (let i = 0; i < stride; i++) {
        outL[i] = mixL[i] - s * vocL[i];
        outR[i] = mixR[i] - s * vocR[i];
      }
      return {
        left: outL, right: outR,
        // copies: the segmenter may reuse its buffers, and these are transferred to the audio thread
        vocals: { left: vocL.slice(0, stride), right: vocR.slice(0, stride), strength: s },
        ...analyze(vocL, vocR),
      };
    },
    /**
     * What the lyrics timing hears of a stretch of separated vocals (a stride's worth): their
     * loudness and pitch per frame, and the singing itself if there's enough of it. For live
     * chunks, and a queued song's start separated ahead (engine-worker.js prefill).
     */
    analyze,
  };

  function analyze(vocL, vocR) {
    const n = vocL.length;
    const values = rmsEnvelope(vocL, vocR, frameSamples);
    const voiced = [];
    values.forEach((v, i) => { if (v > VOICED_RMS) voiced.push(i); });
    let speech = null, speechSpan = null;
    const speechVoicedSec = voiced.length * ENVELOPE_FRAME_SEC;
    if (voiced.length * ENVELOPE_FRAME_SEC >= MIN_VOICED_SEC) {
      // mono at the engine rate; the transcriber resamples, keeping that work off the audio path
      speech = new Float32Array(n);
      for (let i = 0; i < n; i++) speech[i] = (vocL[i] + vocR[i]) / 2;
      // where in the chunk the singing is: anchors use its middle, not the chunk's
      speechSpan = { from: voiced[0] * ENVELOPE_FRAME_SEC, to: (voiced[voiced.length - 1] + 1) * ENVELOPE_FRAME_SEC };
    }
    return {
      // pitch per frame too: tells a duet's two singers apart (lyrics/voices.js)
      envelope: { frameSec: ENVELOPE_FRAME_SEC, values, voice: voiceFrames(vocL, vocR, frameSamples, sampleRate) },
      speech, speechRate: sampleRate, speechSpan, speechVoicedSec, // separated vocals, or null
    };
  }
}
