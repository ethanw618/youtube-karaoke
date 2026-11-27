// Dev-only spike: runs the real AI engine on a synthetic test mix (or a chosen file) and reports
// speed, NaN check and separation quality. Results also land in window.aiDemoResult.

import { createEngine } from '../src/audio/engines/ai.js';
import { createSeparator } from '../src/audio/ai/htdemucs.js';

const SR = 48000;
const logEl = document.getElementById('log');
const log = (msg) => { logEl.textContent += `\n${msg}`; console.log(msg); };

function corr(a, b, from, to) {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  const n = to - from;
  for (let i = from; i < to; i++) { sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i]; }
  const cov = sab - (sa * sb) / n;
  return cov / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
}

async function decodeAt48k(arrayBuffer) {
  const ctx = new OfflineAudioContext(2, 1, SR);
  return ctx.decodeAudioData(arrayBuffer);
}

/** Creates the engine with a timed separator, so per-segment times are measured. */
async function makeEngine(times) {
  return createEngine({
    sampleRate: SR,
    onProgress: (p) => { logEl.dataset.progress = `${p.phase} ${Math.round(p.fraction * 100)}%`; },
    deps: {
      createSeparator: async (opts) => {
        const s = await createSeparator(opts);
        return {
          async separate(l, r) {
            const t0 = performance.now();
            const res = await s.separate(l, r);
            times.push((performance.now() - t0) / 1000);
            return res;
          },
        };
      },
    },
  });
}

/** Runs the engine over whole channels; returns instrumental and estimated vocals, aligned to the input. */
async function separateAll(engine, L, R) {
  const n = engine.chunkSize;
  const chunks = Math.ceil((L.length + engine.outputDelaySamples) / n);
  const instL = new Float32Array(chunks * n), instR = new Float32Array(chunks * n);
  for (let k = 0; k < chunks; k++) {
    const l = new Float32Array(n), r = new Float32Array(n);
    l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
    r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
    const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
    instL.set(out.left, k * n); instR.set(out.right, k * n);
    logEl.dataset.progress = `separating ${k + 1}/${chunks}`;
  }
  const d = engine.outputDelaySamples;
  const iL = instL.slice(d, d + L.length), iR = instR.slice(d, d + L.length);
  const vL = L.map((x, i) => x - iL[i]), vR = R.map((x, i) => x - iR[i]);
  return { iL, iR, vL, vR };
}

function buildTestMix(voice) {
  const len = Math.ceil(24 * SR);
  const L = new Float32Array(len), R = new Float32Array(len), V = new Float32Array(len);
  const start = SR;
  for (let i = 0; i < voice.length && start + i < len; i++) V[start + i] = voice[i] * 0.6;
  const chord = [220, 277.18, 329.63];
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let saw = 0;
    for (const f of chord) saw += ((t * f) % 1) * 2 - 1;
    saw *= 0.06;
    const beat = t % 0.5;
    const kick = beat < 0.12 ? Math.sin(2 * Math.PI * 55 * beat) * Math.exp(-beat * 30) * 0.5 : 0;
    const hat = (t + 0.25) % 0.5 < 0.03 ? (Math.random() * 2 - 1) * 0.08 : 0;
    L[i] = V[i] + saw * 0.9 + kick + hat * 0.2;
    R[i] = V[i] + saw * 0.3 + kick + hat * 0.9;
  }
  return { L, R, V, voiceFrom: start, voiceTo: start + voice.length };
}

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = { webgpu: !!navigator.gpu };
  window.aiDemoResult = result;
  try {
    log(`WebGPU available: ${result.webgpu}`);
    const voiceRes = await fetch('test-voice.wav');
    if (!voiceRes.ok) throw new Error('dev/test-voice.wav missing — run dev/make-test-voice.sh');
    const voice = (await decodeAt48k(await voiceRes.arrayBuffer())).getChannelData(0);
    const mix = buildTestMix(voice);

    const times = [];
    const t0 = performance.now();
    const engine = await makeEngine(times);
    result.loadSeconds = (performance.now() - t0) / 1000;
    result.warmupSeconds = engine.warmupSeconds;
    result.latencySeconds = (engine.latencySamples + engine.outputDelaySamples) / SR;
    log(`Engine ready in ${result.loadSeconds.toFixed(1)} s, warm-up ${engine.warmupSeconds.toFixed(2)} s, total delay ${result.latencySeconds.toFixed(1)} s`);

    times.length = 0;
    const { iL, iR, vL, vR } = await separateAll(engine, mix.L, mix.R);
    const sorted = [...times].sort((a, b) => a - b);
    result.segmentTimes = times;
    result.medianSegmentSec = sorted[Math.floor(sorted.length / 2)];
    result.nan = [iL, iR, vL, vR].some((a) => a.some((x) => !Number.isFinite(x)));
    const vMono = vL.map((x, i) => (x + vR[i]) / 2), iMono = iL.map((x, i) => (x + iR[i]) / 2);
    result.vocalCorr = corr(vMono, mix.V, mix.voiceFrom, mix.voiceTo);
    result.instCorr = corr(iMono, mix.V, mix.voiceFrom, mix.voiceTo);
    result.pass = !result.nan && result.vocalCorr >= 0.7 && result.instCorr <= 0.3 && result.medianSegmentSec <= 2.9;
    log(`Segments: ${times.map((t) => t.toFixed(2)).join(', ')} s (median ${result.medianSegmentSec.toFixed(2)} s)`);
    log(`NaN/Inf: ${result.nan}`);
    log(`Vocals vs true voice correlation: ${result.vocalCorr.toFixed(3)} (need ≥ 0.7)`);
    log(`Instrumental vs true voice correlation: ${result.instCorr.toFixed(3)} (need ≤ 0.3)`);
    log(`PASS: ${result.pass}`);
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});

// Try your own song
let ctx = null, source = null, buffers = null;
const btns = ['playInst', 'playVoc', 'stop'].map((id) => document.getElementById(id));
document.getElementById('file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  logEl.textContent = `Separating ${file.name}…`;
  const audio = await decodeAt48k(await file.arrayBuffer());
  const L = audio.getChannelData(0), R = audio.numberOfChannels > 1 ? audio.getChannelData(1) : L;
  const engine = await makeEngine([]);
  const t0 = performance.now();
  const { iL, iR, vL, vR } = await separateAll(engine, L, R);
  log(`Done in ${((performance.now() - t0) / 1000).toFixed(1)} s for ${(L.length / SR).toFixed(1)} s of audio`);
  ctx = ctx || new AudioContext({ sampleRate: SR });
  const make = (a, b) => { const buf = ctx.createBuffer(2, a.length, SR); buf.copyToChannel(a, 0); buf.copyToChannel(b, 1); return buf; };
  buffers = { inst: make(iL, iR), voc: make(vL, vR) };
  btns.forEach((b) => { b.disabled = false; });
});
const play = (buf) => { source?.stop(); source = ctx.createBufferSource(); source.buffer = buf; source.connect(ctx.destination); source.start(); };
btns[0].addEventListener('click', () => play(buffers.inst));
btns[1].addEventListener('click', () => play(buffers.voc));
btns[2].addEventListener('click', () => source?.stop());
