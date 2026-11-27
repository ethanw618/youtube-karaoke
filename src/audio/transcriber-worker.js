// Module Worker that transcribes separated vocals with Whisper (transformers.js, WebGPU), on the Mac.
//   main → worker: { type: 'init' } | { type: 'transcribe', id, audio (mono), rate, language? }
//   worker → main: { type: 'progress', fraction } | { type: 'ready' } | { type: 'failed', reason }
//                  { type: 'text', id, text }

import { pipeline, env } from '../../vendor/transformers/transformers.min.js';
import { resample } from './ai/dsp.js';

const MODEL = 'onnx-community/whisper-small';
env.backends.onnx.wasm.wasmPaths = new URL('../../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // no cross-origin isolation in the extension
env.allowLocalModels = false;

let asr = null;

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    const files = new Map(); // file → { loaded, total }
    let lastPct = -1;
    try {
      asr = await pipeline('automatic-speech-recognition', MODEL, {
        device: 'webgpu',
        dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
        progress_callback: (p) => {
          if (p.status !== 'progress' || !p.total) return;
          files.set(p.file, { loaded: p.loaded, total: p.total });
          let loaded = 0, total = 0;
          for (const f of files.values()) { loaded += f.loaded; total += f.total; }
          const pct = Math.floor((loaded / total) * 100);
          if (pct !== lastPct) { lastPct = pct; self.postMessage({ type: 'progress', fraction: loaded / total }); }
        },
      });
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
    }
  } else if (msg.type === 'transcribe' && asr) {
    try {
      const audio = msg.rate === 16000 ? msg.audio
        : resample(msg.audio, msg.rate, 16000, Math.round((msg.audio.length * 16000) / msg.rate));
      // no language: Whisper detects it (transcribed lyrics for a song with no lyrics found)
      const { text } = await asr(audio, { task: 'transcribe', ...(msg.language ? { language: msg.language } : {}) });
      self.postMessage({ type: 'text', id: msg.id, text: text || '' });
    } catch (err) {
      self.postMessage({ type: 'text', id: msg.id, text: '', error: String(err && err.message || err) });
    }
  }
};
