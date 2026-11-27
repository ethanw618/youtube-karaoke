// Dev check: the extension's live lyrics-timing path on a test mix, with real model output.
// Results land in window.liveCheck.

import { createEngine } from '../src/audio/engines/ai.js';
import { LiveTiming } from '../src/lyrics/align/live.js';

const SR = 48000;
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };

async function decode48k(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, SR).decodeAudioData(buf)).getChannelData(0);
}

/** Lines (both languages, alternating) placed back to back with short gaps, over synthetic music. */
async function buildMix(all) {
  const order = [];
  for (let i = 0; i < 8; i++) order.push(all.find((l) => l.lang === 'ko' && l.i === i), all.find((l) => l.lang === 'en' && l.i === i));
  const placed = [], clips = [];
  let t = 6;
  for (const l of order) {
    const pcm = await decode48k(`asr-lines/${l.file}`);
    let lead = 0;
    while (lead < pcm.length && Math.abs(pcm[lead]) < 0.01) lead++;
    placed.push({ text: l.text, start: t + lead / SR, end: t + pcm.length / SR });
    clips.push({ at: Math.round(t * SR), pcm });
    t += pcm.length / SR + 0.4;
  }
  const len = Math.ceil((t + 12) * SR);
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
  const result = {};
  window.liveCheck = result;
  try {
    const all = await (await fetch('asr-lines/lines.json')).json();
    const { L, R, placed } = await buildMix(all);
    // the lyrics as a lyric site would have them: right text, timing 3 s off (it isn't used)
    const lines = placed.map((p) => ({ start: p.start - 3, end: p.end - 3, text: p.text }));
    const engine = await createEngine({ sampleRate: SR });
    const worker = new Worker(new URL('../src/audio/aligner-worker.js', import.meta.url), { type: 'module' });
    const pending = new Map();
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') pending.get('ready')?.();
      if (m.type === 'failed') { result.error = m.reason; log(`aligner failed: ${m.reason}`); }
      if (m.type === 'emissions') pending.get(m.id)?.(m);
    };
    const ready = new Promise((r) => pending.set('ready', r));
    worker.postMessage({ type: 'init' });
    await ready;
    log('aligner ready');
    const star = new URLSearchParams(location.search).get('star');
    const live = new LiveTiming(lines, star ? { star: Number(star) } : {});
    const n = engine.chunkSize, d = engine.outputDelaySamples;
    const chunks = Math.ceil((L.length + d) / n);
    let id = 0, nextRun = 2, emitMs = [];
    const runs = [];
    for (let k = 0; k < chunks; k++) {
      const l = new Float32Array(n), r = new Float32Array(n);
      l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
      r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
      const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
      const t0 = (k * n - d) / SR; // the output chunk's first sample, in audio (= video) time
      if (out.speech) {
        const myId = ++id;
        const t = performance.now();
        const m = await new Promise((res) => {
          pending.set(myId, res);
          worker.postMessage({ type: 'emit', id: myId, audio: out.speech, rate: out.speechRate, epochMs: t0 * 1000 }, [out.speech.buffer]);
        });
        emitMs.push(performance.now() - t);
        if (m.error) { log(`emit error: ${m.error}`); continue; }
        live.addEmissions({ t0: m.epochMs / 1000, frameSec: m.frameSec, T: m.T, V: m.V, data: m.data });
      }
      // the tab runs every 2 s; here, after each chunk (≈ 5.85 s), as often as it would have
      const tNow = ((k + 1) * n - d) / SR;
      while (nextRun <= tNow) { live.run(); runs.push(live.lastRun); nextRun += 2; }
    }
    const rows = placed.map((p, i) => {
      const tl = live.timed.get(i);
      return { i, text: p.text.slice(0, 24), truth: +p.start.toFixed(2), timed: tl ? +tl.start.toFixed(2) : null,
        err: tl ? +(tl.start - p.start).toFixed(2) : null, words: tl ? tl.words.length : 0 };
    });
    const errs = rows.filter((r) => r.err !== null).map((r) => Math.abs(r.err)).sort((a, b) => a - b);
    result.rows = rows;
    result.timed = errs.length;
    result.medianErr = errs[Math.floor(errs.length / 2)];
    result.maxErr = errs[errs.length - 1];
    result.emitMsMedian = emitMs.sort((a, b) => a - b)[Math.floor(emitMs.length / 2)];
    log(`timed ${errs.length}/${rows.length} lines; start error median ${result.medianErr} s, max ${result.maxErr} s; ` +
      `model ${Math.round(result.emitMsMedian)} ms per 5.85 s chunk`);
    for (const r of rows) log(`${r.i} ${r.truth} → ${r.timed ?? '–'} (${r.err ?? 'not timed'}) ${r.text}`);
    // for lines not timed: what each window scored them (window end, d used, mean log-prob, start)
    for (const r of rows.filter((x) => x.timed === null)) {
      const seen = runs.filter(Boolean).map((run) => ({ at: +run.at.toFixed(1), d: run.d, s: run.stats.find((x) => x.i === r.i) }))
        .filter((x) => x.s);
      log(`line ${r.i} (truth ${r.truth}): ${seen.map((x) => `[win→${x.at} d=${x.d} mean ${x.s.mean} at ${x.s.start}]`).join(' ') || 'never fully inside a window'}`);
    }
    result.runs = runs;
    window.liveObj = live;
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
