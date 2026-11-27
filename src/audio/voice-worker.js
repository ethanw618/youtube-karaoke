// Module Worker: voice prints of the separated vocals, for telling a duet's two singers apart
// whatever pitch they sing at (lyrics/voices.js). A speaker-embedding model (CAM++, 3D-Speaker,
// trained on Chinese and English speech; onnxruntime-web on the CPU) hears 2 s windows every 1 s.
//   main → worker: { type: 'init' } | { type: 'audio', audio (mono), rate, epochMs }
//   worker → main: { type: 'progress', fraction } | { type: 'ready' } | { type: 'failed', reason }
//                  | { type: 'prints', epochMs, windows: [{ t (s after epochMs), emb: number[] }] }

import { fetchModel } from './ai/model-store.js';
import { resample } from './ai/dsp.js';
import { fbank, BANDS } from './ai/fbank.js';
import { PrintStream } from './ai/prints.js';

// (pinned: the file this was tested with)
export const MODEL_URL = 'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/a8055d6daef723a6a4ecf4de233708575bf4994f/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';
const SR = 16000;
const MIN_RMS = 0.01; // quieter windows aren't singing
const MAX_QUEUE = 8; // chunks waiting; when behind (a slow CPU), the oldest are dropped

let ort = null, session = null;
const stream = new PrintStream();
const queue = [];
let busy = false;

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      const base = new URL('../../vendor/onnxruntime-web/', import.meta.url).href;
      ort = await import(`${base}ort.webgpu.bundle.min.mjs`);
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1; // no cross-origin isolation in the extension
      ort.env.logLevel = 'error';
      const model = await fetchModel(MODEL_URL, { onProgress: (fraction) => self.postMessage({ type: 'progress', fraction }) });
      session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
    }
  } else if (msg.type === 'audio' && session) {
    const a16 = msg.rate === SR ? msg.audio : resample(msg.audio, msg.rate, SR, Math.round((msg.audio.length * SR) / msg.rate));
    queue.push({ epochMs: msg.epochMs, windows: stream.push(a16, msg.epochMs) });
    while (queue.length > MAX_QUEUE) queue.shift();
    if (!busy) drain();
  }
};

async function drain() {
  busy = true;
  while (queue.length) {
    const { epochMs, windows } = queue.shift();
    const out = [];
    for (const w of windows) {
      let e = 0;
      for (const v of w.audio) e += v * v;
      if (Math.sqrt(e / w.audio.length) < MIN_RMS) continue;
      try {
        const emb = await embed(w.audio);
        if (emb) out.push({ t: w.t, emb: Array.from(emb, (v) => Math.round(v * 1000) / 1000) });
      } catch (err) {
        self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
        return;
      }
    }
    if (out.length) self.postMessage({ type: 'prints', epochMs, windows: out });
  }
  busy = false;
}

async function embed(audio) {
  const f = fbank(audio);
  if (!f) return null;
  const r = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', f.data, [1, f.T, BANDS]) });
  return r[session.outputNames[0]].data;
}
