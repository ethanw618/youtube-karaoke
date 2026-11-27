// Module Worker that transcribes separated vocals with Whisper (transformers.js, WebGPU), on the Mac.
//   main → worker: { type: 'init' } | { type: 'transcribe', id, audio (mono), rate, language?, song? }
//   worker → main: { type: 'progress', fraction } | { type: 'ready' } | { type: 'failed', reason }
//                  { type: 'text', id, text, language }
// With no language given, it's detected from the singing, adding up over the chunks of one `song`.

import { pipeline, env, Tensor } from '../../vendor/transformers/transformers.min.js';
import { resample } from './ai/dsp.js';
import { LanguageVote, languageProbs } from './language-vote.js';
import { maxTokensFor, isLoop, collapseRepeats } from './whisper-loop.js';

const MODEL = 'onnx-community/whisper-small';
env.backends.onnx.wasm.wasmPaths = new URL('../../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // no cross-origin isolation in the extension
env.allowLocalModels = false;

let asr = null;
let vote = new LanguageVote();

/** Whisper's language guess for one chunk (16 kHz): its first decoder step, over the languages. */
async function detectLanguage(audio) {
  const langToId = asr.model.generation_config?.lang_to_id;
  if (!langToId) return null;
  const { input_features } = await asr.processor(audio);
  const start = asr.model.generation_config.decoder_start_token_id;
  const decoder_input_ids = new Tensor('int64', BigInt64Array.from([BigInt(start)]), [1, 1]);
  const { logits } = await asr.model({ input_features, decoder_input_ids });
  // real numbers only (a half-float output arrives as raw bits where Float16Array is missing)
  const ok = logits.data instanceof Float32Array || (typeof Float16Array !== 'undefined' && logits.data instanceof Float16Array);
  return ok ? languageProbs(logits.data, langToId) : null;
}

/**
 * Transcribes one chunk (16 kHz). Output stuck repeating a phrase (whisper-loop.js) is decoded
 * again with no 3 tokens repeated; still a loop, its repeats are cut to two.
 */
async function transcribe(audio, language) {
  const sec = audio.length / 16000;
  const cap = maxTokensFor(sec);
  const opts = { task: 'transcribe', max_new_tokens: cap, ...(language ? { language } : {}) };
  const loop = (text) => isLoop({ text, sec, cap, tokens: asr.tokenizer.encode(text, { add_special_tokens: false }).length });
  let { text = '' } = await asr(audio, opts);
  if (!loop(text)) return text;
  ({ text = '' } = await asr(audio, { ...opts, no_repeat_ngram_size: 3 }));
  return loop(text) ? collapseRepeats(text) : text;
}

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
      // no language: detected from the singing (transcribed lyrics for a song with no lyrics
      // found); transformers.js itself would transcribe as English
      let language = msg.language || null;
      if (!language) {
        if (vote.key !== (msg.song ?? null)) vote = new LanguageVote(msg.song ?? null);
        if (!vote.settled) {
          try { const probs = await detectLanguage(audio); if (probs) vote.add(probs); } catch { /* transcribe anyway */ }
        }
        language = vote.best;
      }
      const text = await transcribe(audio, language);
      self.postMessage({ type: 'text', id: msg.id, text, language });
    } catch (err) {
      self.postMessage({ type: 'text', id: msg.id, text: '', error: String(err && err.message || err) });
    }
  }
};
