// Dev-only spike: MMS forced aligner (transformers.js, WebGPU) times known lyric text against
// (separated) vocals. Results also land in window.alignDemoResult.

import { AutoModelForCTC, AutoFeatureExtractor, env } from '../vendor/transformers/transformers.min.js';
import { createEngine } from '../src/audio/engines/ai.js';
import { resample } from '../src/audio/ai/dsp.js';

const to16k = (x) => resample(x, SR, ASR_SR, Math.round((x.length * ASR_SR) / SR));
import { romanizeLine } from '../src/lyrics/align/romanize.js';
import { logSoftmax, alignUnits } from '../src/lyrics/align/ctc-align.js';
import { foldHanzi } from '../src/lyrics/hanzi-fold.js';

const SR = 48000, ASR_SR = 16000;
const MODEL = 'onnx-community/mms-300m-1130-forced-aligner-ONNX';
const params = new URLSearchParams(location.search);
const DTYPE = params.get('dtype') || 'q4f16';
const STAR = params.has('star') ? Number(params.get('star')) : -2; // gap cost per frame (log-prob)
const WINDOW_SEC = 30, HOP_SEC = 25; // emissions computed in overlapping windows (attention is O(T²))
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };

env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;
env.allowLocalModels = false;

let aligner = null;
async function loadAligner() {
  if (aligner) return aligner;
  const t0 = performance.now();
  const [model, fe] = await Promise.all([
    AutoModelForCTC.from_pretrained(MODEL, { device: 'webgpu', dtype: DTYPE }),
    AutoFeatureExtractor.from_pretrained(MODEL),
  ]);
  const vocab = await (await fetch(`https://huggingface.co/${MODEL}/resolve/main/vocab.json`)).json();
  aligner = { model, fe, vocab, loadSeconds: (performance.now() - t0) / 1000 };
  return aligner;
}

/** Frame log-probabilities for 16 kHz mono audio, windowed. @returns { logp, T, V, frameSec } */
export async function emissions(audio16) {
  const { model, fe } = await loadAligner();
  const win = WINDOW_SEC * ASR_SR, hop = HOP_SEC * ASR_SR;
  const parts = [];
  let V = 0, frameSec = 0;
  for (let at = 0; at < audio16.length; at += hop) {
    const chunk = audio16.subarray(at, Math.min(at + win, audio16.length));
    if (chunk.length < ASR_SR * 0.5) break;
    const inputs = await fe(chunk);
    const { logits } = await model(inputs);
    const [, T, v] = logits.dims;
    V = v;
    frameSec = chunk.length / ASR_SR / T;
    const data = logits.data instanceof Float32Array ? logits.data : Float32Array.from(logits.data);
    // keep the frames this window owns: from its start (or the overlap middle) to the hop end
    const keepFrom = at === 0 ? 0 : Math.round(((win - hop) / 2) / ASR_SR / frameSec);
    const last = at + win >= audio16.length;
    const keepTo = last ? T : Math.round((hop + (win - hop) / 2) / ASR_SR / frameSec);
    parts.push(data.subarray(keepFrom * V, keepTo * V));
    if (last) break;
  }
  const T = parts.reduce((n, p) => n + p.length / V, 0);
  const logp = new Float32Array(T * V);
  let o = 0;
  for (const p of parts) { logp.set(p, o); o += p.length; }
  return { logp: logSoftmax(logp, T, V), T, V, frameSec };
}

export async function timeLines(audio16, texts, han) {
  const { vocab } = await loadAligner();
  const t0 = performance.now();
  const e = await emissions(audio16);
  const tEmit = (performance.now() - t0) / 1000;
  const lineUnits = texts.map((t) => romanizeLine(t, { han }));
  const t1 = performance.now();
  const units = alignUnits(e.logp, e.T, e.V, e.frameSec, lineUnits, vocab, { starPenalty: STAR });
  return { units, emitSeconds: tEmit, alignSeconds: (performance.now() - t1) / 1000, audioSeconds: audio16.length / ASR_SR };
}

async function decode48k(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, SR).decodeAudioData(buf)).getChannelData(0);
}

/** Spoken lines placed with gaps; optional synthetic music. */
export async function buildTest(lines, withMusic, gapSec = 1.5) {
  const placed = [], clips = [];
  let t = 2;
  for (const l of lines) {
    const pcm = await decode48k(`asr-lines/${l.file}`);
    let lead = 0; // the clip's own leading silence: the true start is the first sound
    while (lead < pcm.length && Math.abs(pcm[lead]) < 0.01) lead++;
    placed.push({ ...l, start: t + lead / SR, end: t + pcm.length / SR });
    clips.push({ at: Math.round(t * SR), pcm });
    t += pcm.length / SR + gapSec;
  }
  const len = Math.ceil((t + 8) * SR);
  const L = new Float32Array(len), R = new Float32Array(len);
  for (const { at, pcm } of clips) for (let i = 0; i < pcm.length; i++) { L[at + i] += pcm[i] * 0.6; R[at + i] += pcm[i] * 0.6; }
  if (withMusic) {
    const chord = [220, 277.18, 329.63];
    for (let i = 0; i < len; i++) {
      const tt = i / SR;
      let saw = 0; for (const f of chord) saw += ((tt * f) % 1) * 2 - 1;
      const beat = tt % 0.5;
      const kick = beat < 0.12 ? Math.sin(2 * Math.PI * 55 * beat) * Math.exp(-beat * 30) * 0.5 : 0;
      L[i] += saw * 0.06 * 0.9 + kick; R[i] += saw * 0.06 * 0.3 + kick;
    }
  }
  return { L, R, placed };
}

async function separateVocals(L, R) {
  const engine = await createEngine({ sampleRate: SR });
  const n = engine.chunkSize, d = engine.outputDelaySamples;
  const chunks = Math.ceil((L.length + d) / n);
  const voc = new Float32Array(chunks * n);
  for (let k = 0; k < chunks; k++) {
    const l = new Float32Array(n), r = new Float32Array(n);
    l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
    r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
    const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
    for (let i = 0; i < n; i++) {
      const src = k * n + i - d; // output is delayed by d
      if (src >= 0 && src < L.length) voc[src] = (L[src] + R[src]) / 2 - (out.left[i] + out.right[i]) / 2;
    }
    logEl.dataset.progress = `separating ${k + 1}/${chunks}`;
  }
  return voc.subarray(0, L.length);
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = { dtype: DTYPE, cases: {} };
  window.alignDemoResult = result;
  try {
    const all = await (await fetch('asr-lines/lines.json')).json();
    const a = await loadAligner();
    result.loadSeconds = a.loadSeconds;
    log(`aligner (${DTYPE}) loaded in ${a.loadSeconds.toFixed(1)} s`);
    for (const lang of ['ko', 'en']) {
      for (const mode of ['clean', 'separated']) {
        const lines = all.filter((l) => l.lang === lang);
        const { L, R, placed } = await buildTest(lines, mode === 'separated');
        const mono = mode === 'separated' ? await separateVocals(L, R) : L;
        const r = await timeLines(to16k(mono), lines.map((l) => l.text));
        if (!r.units) { log(`${lang}/${mode}: alignment failed`); continue; }
        const errs = placed.map((p, i) => {
          const u = r.units[i].filter((x) => x.start !== null);
          return { startErr: u[0].start - p.start, endErr: u[u.length - 1].end - p.end };
        });
        const absStart = errs.map((e) => Math.abs(e.startErr));
        result.cases[`${lang}/${mode}`] = { errs, emitSeconds: r.emitSeconds, alignSeconds: r.alignSeconds, audioSeconds: r.audioSeconds };
        log(`${lang}/${mode}: line start error median ${median(absStart).toFixed(2)} s, max ${Math.max(...absStart).toFixed(2)} s; ` +
          `model ${r.emitSeconds.toFixed(2)} s + align ${r.alignSeconds.toFixed(2)} s for ${r.audioSeconds.toFixed(0)} s of audio`);
      }
    }
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});

/** Word-level test: words recorded one by one (true starts known), optional ad-lib mid-way. */
async function wordTest(lang, withAdlib) {
  const clips = (await (await fetch('asr-words/words.json')).json()).filter((c) => c.lang === lang);
  const words = clips.filter((c) => !c.adlib);
  const order = withAdlib ? [...words.slice(0, 4), clips.find((c) => c.adlib), ...words.slice(4)] : words;
  const asLines = order.map((c) => ({ file: `../asr-words/${c.file}`, text: c.text, adlib: !!c.adlib }));
  const { L, R, placed } = await buildTest(asLines.map((l) => ({ ...l, file: l.file })), true, 0.25);
  const voc = await separateVocals(L, R);
  const text = words.map((w) => w.text).join(' ');
  const r = await timeLines(to16k(voc), [text]);
  const units = r.units[0].filter((u) => u.start !== null);
  // per word: the first unit inside that word's character range
  const truth = placed.filter((p) => !p.adlib);
  let cursor = 0;
  const errs = truth.map((p) => {
    const from = text.indexOf(p.text, cursor); cursor = from + p.text.length;
    const u = units.find((x) => x.from >= from && x.from < cursor);
    return u ? u.start - p.start : null;
  });
  return errs;
}

document.getElementById('runWords').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = { words: {} };
  window.alignDemoResult = result;
  try {
    await loadAligner();
    for (const lang of ['en', 'ko']) {
      for (const adlib of [false, true]) {
        const errs = await wordTest(lang, adlib);
        const abs = errs.filter((e) => e !== null).map(Math.abs);
        result.words[`${lang}${adlib ? '+adlib' : ''}`] = errs.map((e) => (e === null ? null : Math.round(e * 100) / 100));
        log(`${lang}${adlib ? ' with an ad-lib' : ''}: word start error median ${median(abs).toFixed(2)} s, max ${Math.max(...abs).toFixed(2)} s ` +
          `(${errs.map((e) => (e === null ? '–' : e.toFixed(2))).join(' ')})`);
      }
    }
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});

// ---------- a real song ----------

let ctx = null, buffer = null, source = null, timed = null, startedAt = 0, raf = 0;
const fileEl = document.getElementById('file'), alignBtn = document.getElementById('align');
const playBtn = document.getElementById('play'), stopBtn = document.getElementById('stop');
fileEl.addEventListener('change', () => { alignBtn.disabled = !fileEl.files[0]; });

const hanTables = {};
async function hanRomanizer(kind) {
  if (kind === 'none') return () => null;
  if (!hanTables[kind]) {
    const t = await (await fetch(`../src/lyrics/align/han-${kind}.json`)).json();
    // Simplified forms read like their Traditional ones (the table is keyed by Traditional)
    for (const ch of Object.keys(t)) { const s = foldHanzi(ch); if (!(s in t)) t[s] = t[ch]; }
    hanTables[kind] = t;
  }
  const t = hanTables[kind];
  return (ch) => t[ch] || null;
}

alignBtn.addEventListener('click', async () => {
  const file = fileEl.files[0];
  const texts = document.getElementById('lyrics').value.split('\n')
    .map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).filter(Boolean);
  if (!file || !texts.length) return;
  logEl.textContent = `Separating ${file.name}…`;
  try {
    const audio = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await file.arrayBuffer());
    const L = audio.getChannelData(0), R = audio.numberOfChannels > 1 ? audio.getChannelData(1) : L;
    const t0 = performance.now();
    const voc = await separateVocals(L, R);
    log(`separated in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const r = await timeLines(to16k(voc), texts, await hanRomanizer(document.getElementById('han').value));
    if (!r.units) { log('alignment failed (more letters than frames?)'); return; }
    log(`timed ${texts.length} lines: model ${r.emitSeconds.toFixed(1)} s + align ${r.alignSeconds.toFixed(2)} s for ${r.audioSeconds.toFixed(0)} s of audio`);
    timed = texts.map((text, i) => ({ text, units: r.units[i] }));
    window.alignDemoResult = { song: timed.map((l) => ({ text: l.text, start: l.units.find((u) => u.start !== null)?.start ?? null })) };
    ctx = ctx || new AudioContext();
    buffer = audio;
    playBtn.disabled = stopBtn.disabled = false;
    render(0);
  } catch (err) {
    log(`ERROR: ${err && err.stack || err}`);
  }
});

function render(t) {
  const el = document.getElementById('karaoke');
  const lineStart = (l) => l.units.find((u) => u.start !== null)?.start ?? Infinity;
  let now = timed.findIndex((l, i) => t >= lineStart(l) - 0.5 && (i + 1 >= timed.length || t < lineStart(timed[i + 1]) - 0.5));
  if (now < 0) now = 0;
  const show = timed.slice(Math.max(0, now - 1), now + 2);
  el.replaceChildren(...show.map((l) => {
    const div = document.createElement('div');
    div.className = `line${l === timed[now] ? ' now' : ''}`;
    let sung = 0;
    for (const u of l.units) if (u.start !== null && t >= u.start) sung = u.to;
    const a = document.createElement('span'); a.className = 'sung'; a.textContent = l.text.slice(0, sung);
    div.append(a, l.text.slice(sung));
    return div;
  }));
}

playBtn.addEventListener('click', () => {
  source?.stop();
  source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  startedAt = ctx.currentTime;
  cancelAnimationFrame(raf);
  const tick = () => { render(ctx.currentTime - startedAt); raf = requestAnimationFrame(tick); };
  tick();
});
stopBtn.addEventListener('click', () => { source?.stop(); cancelAnimationFrame(raf); });
