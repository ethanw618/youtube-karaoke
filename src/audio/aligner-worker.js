// Module Worker running the lyrics-timing model (MMS forced aligner's acoustic model,
// transformers.js, WebGPU) on separated vocals, on the Mac. Experimental.
//   main → worker: { type: 'init' } | { type: 'emit', id, audio (mono), rate, epochMs }
//   worker → main: { type: 'progress', fraction } | { type: 'ready' } | { type: 'failed', reason }
//                  { type: 'emissions', id, epochMs, frameSec, T, V, data: Uint8Array (q = −logp × 10) }
//                  | { type: 'emissions', id, error }

import { AutoModelForCTC, AutoFeatureExtractor, env } from '../../vendor/transformers/transformers.min.js';
import { resample } from './ai/dsp.js';
import { logSoftmax } from '../lyrics/align/ctc-align.js';

const MODEL = 'onnx-community/mms-300m-1130-forced-aligner-ONNX';
const SR = 16000;
const CONTEXT_SEC = 1; // audio before a chunk, so its first frames aren't judged without context
env.backends.onnx.wasm.wasmPaths = new URL('../../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // no cross-origin isolation in the extension
env.allowLocalModels = false;

let model = null, fe = null;
let prev = null; // { endMs, tail: Float32Array } of the last chunk, for context

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    const files = new Map();
    try {
      const progress_callback = (p) => {
        if (p.status !== 'progress' || !p.total) return;
        files.set(p.file, { loaded: p.loaded, total: p.total });
        let loaded = 0, total = 0;
        for (const f of files.values()) { loaded += f.loaded; total += f.total; }
        self.postMessage({ type: 'progress', fraction: loaded / total });
      };
      [model, fe] = await Promise.all([
        AutoModelForCTC.from_pretrained(MODEL, { device: 'webgpu', dtype: 'q4f16', progress_callback }),
        AutoFeatureExtractor.from_pretrained(MODEL),
      ]);
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
    }
  } else if (msg.type === 'emit' && model) {
    try {
      const a16 = msg.rate === SR ? msg.audio : resample(msg.audio, msg.rate, SR, Math.round((msg.audio.length * SR) / msg.rate));
      // prepend the previous chunk's end when it directly precedes this one
      const contiguous = prev && Math.abs(prev.endMs - msg.epochMs) < 60;
      const ctx = contiguous ? prev.tail : new Float32Array(0);
      const input = new Float32Array(ctx.length + a16.length);
      input.set(ctx);
      input.set(a16, ctx.length);
      prev = { endMs: msg.epochMs + (a16.length / SR) * 1000, tail: a16.slice(Math.max(0, a16.length - CONTEXT_SEC * SR)) };

      const { logits } = await model(await fe(input));
      const [, Tall, V] = logits.dims;
      const frameSec = input.length / SR / Tall;
      const lp = logSoftmax(Float32Array.from(logits.data), Tall, V);
      const skip = Math.round(ctx.length / SR / frameSec);
      const T = Tall - skip;
      const data = new Uint8Array(T * V);
      for (let i = 0; i < T * V; i++) data[i] = Math.min(255, Math.round(-lp[skip * V + i] * 10));
      self.postMessage({ type: 'emissions', id: msg.id, epochMs: msg.epochMs, frameSec, T, V, data }, [data.buffer]);
    } catch (err) {
      self.postMessage({ type: 'emissions', id: msg.id, error: String(err && err.message || err) });
    }
  }
};
