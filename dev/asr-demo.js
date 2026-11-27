// Dev-only spike: AI separation → Whisper (transformers.js, WebGPU) → match against known lines.
// Results also land in window.asrDemoResult.

import { pipeline, env } from '../vendor/transformers/transformers.min.js';
import { createEngine } from '../src/audio/engines/ai.js';
import { resample } from '../src/audio/ai/dsp.js';

const SR = 48000;
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };
const params = new URLSearchParams(location.search);
const MODEL = params.get('model') || 'onnx-community/whisper-small';
const CONCURRENT = params.has('concurrent'); // run Whisper alongside separation, as the extension does

env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;
env.allowLocalModels = false;

const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) { const b = s.slice(i, i + 2); m.set(b, (m.get(b) || 0) + 1); }
  return m;
}
function dice(a, b) {
  const A = bigrams(norm(a)), B = bigrams(norm(b));
  let inter = 0, na = 0, nb = 0;
  for (const [k, v] of A) { na += v; inter += Math.min(v, B.get(k) || 0); }
  for (const v of B.values()) nb += v;
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

async function decode48k(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, SR).decodeAudioData(buf)).getChannelData(0);
}

async function buildMix(lines) {
  const placed = [];
  let t = 2;
  const clips = [];
  for (const l of lines) {
    const pcm = await decode48k(`asr-lines/${l.file}`);
    placed.push({ ...l, start: t, end: t + pcm.length / SR });
    clips.push({ at: Math.round(t * SR), pcm });
    t += pcm.length / SR + 1.2;
  }
  const len = Math.ceil((t + 8) * SR);
  const L = new Float32Array(len), R = new Float32Array(len);
  for (const { at, pcm } of clips) for (let i = 0; i < pcm.length; i++) { L[at + i] += pcm[i] * 0.6; R[at + i] += pcm[i] * 0.6; }
  const chord = [220, 277.18, 329.63];
  for (let i = 0; i < len; i++) {
    const tt = i / SR;
    let saw = 0; for (const f of chord) saw += ((tt * f) % 1) * 2 - 1;
    const beat = tt % 0.5;
    const kick = beat < 0.12 ? Math.sin(2 * Math.PI * 55 * beat) * Math.exp(-beat * 30) * 0.5 : 0;
    L[i] += saw * 0.06 * 0.9 + kick; R[i] += saw * 0.06 * 0.3 + kick;
  }
  return { L, R, placed };
}

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = { model: MODEL, webgpu: !!navigator.gpu, langs: {} };
  window.asrDemoResult = result;
  try {
    const all = await (await fetch('asr-lines/lines.json')).json();
    const engine = await createEngine({ sampleRate: SR });
    log(`separation ready (total delay ${((engine.latencySamples + engine.outputDelaySamples) / SR).toFixed(1)} s)`);
    const t0 = performance.now();
    const asr = await pipeline('automatic-speech-recognition', MODEL, {
      device: 'webgpu', dtype: { encoder_model: params.get('enc') || 'fp16', decoder_model_merged: params.get('dec') || 'q4' },
    });
    result.asrLoadSeconds = (performance.now() - t0) / 1000;
    log(`${MODEL} loaded in ${result.asrLoadSeconds.toFixed(1)} s`);

    for (const lang of ['en', 'ko']) {
      const lines = all.filter((l) => l.lang === lang);
      const { L, R, placed } = await buildMix(lines);
      engine.reset();
      const n = engine.chunkSize, d = engine.outputDelaySamples;
      const stats = { chunks: 0, voiced: 0, correct: 0, times: [], sepTimes: [], details: [] };
      const pending = [];
      for (let k = 0; k * n < L.length; k++) {
        const l = new Float32Array(n), r = new Float32Array(n);
        l.set(L.subarray(k * n, (k + 1) * n)); r.set(R.subarray(k * n, (k + 1) * n));
        const mixL = new Float32Array(n), mixR = new Float32Array(n);
        const tSep = performance.now();
        const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
        stats.sepTimes.push((performance.now() - tSep) / 1000);
        // vocals = delayed mix − instrumental; the output chunk covers input [k*n − d, (k+1)*n − d)
        const from = k * n - d;
        for (let i = 0; i < n; i++) { const j = from + i; mixL[i] = j >= 0 && j < L.length ? L[j] : 0; mixR[i] = j >= 0 && j < R.length ? R[j] : 0; }
        const voc = new Float32Array(n);
        for (let i = 0; i < n; i++) voc[i] = ((mixL[i] - out.left[i]) + (mixR[i] - out.right[i])) / 2;
        const voicedSec = out.envelope.values.filter((v) => v > 0.01).length * out.envelope.frameSec;
        const t1 = from / SR, t2 = (from + n) / SR;
        stats.chunks++;
        if (voicedSec < 1.5) continue;
        stats.voiced++;
        const job = (async () => {
          const a16 = resample(voc, SR, 16000, Math.round(n / 3));
          const ts = performance.now();
          const { text } = await asr(a16, { language: lang === 'ko' ? 'korean' : 'english', task: 'transcribe' });
          stats.times.push((performance.now() - ts) / 1000);
          // best window of 1–3 consecutive lines
          let best = { score: -1 }, second = -1;
          for (let i = 0; i < placed.length; i++) for (let w = 1; w <= 3 && i + w <= placed.length; w++) {
            const s = dice(text, placed.slice(i, i + w).map((p) => p.text).join(' '));
            if (s > best.score) { second = Math.max(second, best.score); best = { score: s, i, w }; } else second = Math.max(second, s);
          }
          const sung = placed.filter((p) => p.end > t1 && p.start < t2).map((p) => p.i);
          const picked = Array.from({ length: best.w }, (_, x) => best.i + x);
          const ok = best.score >= 0.5 && picked.some((i) => sung.includes(i));
          if (ok) stats.correct++;
          stats.details.push(`${t1.toFixed(1)}–${t2.toFixed(1)}s sung ${sung.join(',')} → picked ${picked.join(',')} sim ${best.score.toFixed(2)} (2nd ${second.toFixed(2)}) ${ok ? '✓' : '✗'} "${text.trim().slice(0, 60)}"`);
        })();
        if (CONCURRENT) pending.push(job); else await job;
      }
      await Promise.all(pending);
      const sorted = [...stats.times].sort((a, b) => a - b);
      stats.median = sorted[Math.floor(sorted.length / 2)] ?? null;
      result.langs[lang] = stats;
      const sepSorted = [...stats.sepTimes].sort((a, b) => a - b);
      stats.sepMedian = sepSorted[Math.floor(sepSorted.length / 2)];
      stats.sepMax = sepSorted[sepSorted.length - 1];
      log(`\n[${lang}] voiced chunks ${stats.voiced}/${stats.chunks}, matched correctly ${stats.correct}/${stats.voiced}, median ASR ${stats.median?.toFixed(2)} s, separation median ${stats.sepMedian.toFixed(2)} s / max ${stats.sepMax.toFixed(2)} s${CONCURRENT ? ' (concurrent)' : ''}`);
      for (const line of stats.details) log(`  ${line}`);
    }
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
