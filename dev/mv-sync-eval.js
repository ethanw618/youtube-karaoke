// Dev evaluation: the live lyrics-timing path over a whole music video, against references.
// Inputs (dev/media/, gitignored): gee-mv.wav (48 kHz stereo) and gee-lrclib.json (LRCLIB track).
// Emissions are cached in IndexedDB so tuning can replay them without re-running the models.
// Results: window.evalResult; window.evalApi.replay(opts) re-runs LiveTiming on the cache.

import { createEngine } from '../src/audio/engines/ai.js';
import { LiveTiming } from '../src/lyrics/align/live.js';
import { forcedAlign } from '../src/lyrics/align/ctc-align.js';
import { romanizeLine } from '../src/lyrics/align/romanize.js';
import { VOCAB } from '../src/lyrics/align/live.js';
import { parseLyricsfile, linesFromLyricsfile } from '../src/lyrics/lyricsfile.js';
import { displayLines } from '../src/lyrics/align/display.js';

const SR = 48000;
const params = new URLSearchParams(location.search);
const AUDIO = params.get('audio') || 'media/gee-mv.wav';
const LYRICS = params.get('lyrics') || 'media/gee-lrclib.json';
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };
const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

// ---- cache (IndexedDB) ----
function db() {
  return new Promise((res, rej) => {
    const q = indexedDB.open('mv-eval', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('em');
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
async function cacheGet(key) {
  const d = await db();
  return new Promise((res) => { const g = d.transaction('em').objectStore('em').get(key); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); });
}
async function cachePut(key, val) {
  const d = await db();
  return new Promise((res) => { const t = d.transaction('em', 'readwrite'); t.objectStore('em').put(val, key); t.oncomplete = () => res(); });
}

async function loadLines() {
  const track = await (await fetch(LYRICS)).json();
  return linesFromLyricsfile(parseLyricsfile(track.lyricsfile));
}

/** Runs separation + the aligner worker over the whole file, like the extension. */
async function computeEmissions() {
  const buf = await (await fetch(AUDIO)).arrayBuffer();
  const audio = await new OfflineAudioContext(2, 1, SR).decodeAudioData(buf);
  const L = audio.getChannelData(0), R = audio.getChannelData(1);
  const engine = await createEngine({ sampleRate: SR });
  const worker = new Worker(new URL('../src/audio/aligner-worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') pending.get('ready')?.();
    if (m.type === 'failed') log(`aligner failed: ${m.reason}`);
    if (m.type === 'emissions') pending.get(m.id)?.(m);
  };
  const ready = new Promise((r) => pending.set('ready', r));
  worker.postMessage({ type: 'init' });
  await ready;
  const n = engine.chunkSize, d = engine.outputDelaySamples;
  const chunks = Math.ceil((L.length + d) / n);
  const out = [];
  const envelope = []; // [t, loudness] of the separated vocals, like auto-sync gets
  let id = 0;
  for (let k = 0; k < chunks; k++) {
    const l = new Float32Array(n), r = new Float32Array(n);
    l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
    r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
    const o = await engine.processChunk({ left: l, right: r }, { strength: 1 });
    const t0 = (k * n - d) / SR;
    o.envelope.values.forEach((v, j) => envelope.push([t0 + j * o.envelope.frameSec, v]));
    if (o.speech) {
      const myId = ++id;
      const m = await new Promise((res) => {
        pending.set(myId, res);
        worker.postMessage({ type: 'emit', id: myId, audio: o.speech, rate: o.speechRate, epochMs: t0 * 1000 }, [o.speech.buffer]);
      });
      if (!m.error) out.push({ t0: m.epochMs / 1000, frameSec: m.frameSec, T: m.T, V: m.V, data: m.data, chunkEnd: ((k + 1) * n - d) / SR });
    }
    logEl.dataset.progress = `chunk ${k + 1}/${chunks}`;
  }
  worker.terminate();
  out.envelope = envelope;
  return { ems: out, envelope };
}

/** The extension's loop: emissions arrive per chunk; a run every 2 s of playback. */
function replay(lines, ems, opts = {}) {
  const live = new LiveTiming(lines, opts);
  let next = 2;
  const end = ems.length ? ems[ems.length - 1].chunkEnd : 0;
  let e = 0;
  for (let t = 0; t <= end + 2; t += 0.1) {
    while (e < ems.length && ems[e].chunkEnd <= t) { live.addEmissions(ems[e]); e++; }
    if (t >= next) { live.run({ hintD: opts.hintD ?? null }); next += 2; }
  }
  return live;
}

/**
 * What the singer sees, with emissions arriving as in the extension: a chunk's vocals reach the
 * timing model `lead` s of playback before the chunk's end (latency − output delay − separation
 * time − aligner time; ≈ 5.4 s at the 9.83 s latency, ≈ 11.4 s with the 6 s added for AI timing). A run every 2 s of playback, the
 * display rebuilt after each. Per line: the timing in effect when its sweep began, and whether it
 * changed while being sung (with `freeze: false`, the behaviour before lines were held).
 */
function replayShown(lines, ems, ref, { lead = 11.4, freeze = true, ...opts } = {}) {
  const live = new LiveTiming(lines, opts);
  const end = ems.length ? ems[ems.length - 1].chunkEnd : 0;
  let e = 0, next = 2, shown = null;
  const atStart = new Map(), changed = new Set();
  for (let p = 0; p <= end + 2; p = Math.round((p + 0.1) * 10) / 10) {
    while (e < ems.length && ems[e].chunkEnd - lead <= p) { live.addEmissions(ems[e]); e++; }
    if (p >= next) {
      live.run({ hintD: opts.hintD ?? null });
      next += 2;
      if (live.timed.size) shown = displayLines(lines, live.timed, live.shift ?? 0, freeze ? { shown, now: p } : {});
    }
    if (!shown) continue;
    shown.forEach((l, i) => {
      if (l.start > p) return;
      const key = JSON.stringify([r2(l.start), (l.words || []).map((w) => r2(w.start))]);
      if (!atStart.has(i)) atStart.set(i, { key, line: l });
      else if (p < l.end && atStart.get(i).key !== key) changed.add(i);
    });
  }
  const rows = lines.map((l, i) => {
    const a = atStart.get(i)?.line, g = ref[i];
    return { i, text: l.text.slice(0, 22), shownStart: r2(a?.start), ref: r2(g?.start), err: a && g ? r2(a.start - g.start) : null, syllables: !!a?.timed, changed: changed.has(i) };
  });
  const errs = rows.filter((r) => r.err !== null).map((r) => Math.abs(r.err)).sort((x, y) => x - y);
  return {
    rows,
    summary: {
      lines: rows.length, syllablesAtStart: rows.filter((r) => r.syllables).length, changedWhileSung: changed.size,
      errMedian: errs[Math.floor(errs.length / 2)], err90: errs[Math.floor(errs.length * 0.9)], errMax: errs[errs.length - 1],
      over05: errs.filter((x) => x > 0.5).length,
    },
  };
}

/** Reference: the whole song aligned at once (every line, in order). */
function globalAlign(lines, ems) {
  const FRAME = 0.02, V = ems[0].V;
  const kMax = Math.max(...ems.map((m) => Math.round((m.t0 + (m.T - 1) * m.frameSec) / FRAME)));
  const T = kMax + 1;
  const logp = new Float32Array(T * V);
  for (let i = 0; i < T; i++) { logp.fill(-12, i * V, (i + 1) * V); logp[i * V] = -3; }
  for (const m of ems) for (let i = 0; i < m.T; i++) {
    const k = Math.round((m.t0 + i * m.frameSec) / FRAME);
    if (k < 0 || k >= T) continue;
    for (let v = 0; v < V; v++) logp[k * V + v] = -m.data[i * V + v] / 10;
    logp[k * V] -= 3; // same blank bias as LiveTiming
  }
  const tokens = [], gaps = new Set(), lineTok = [];
  lines.forEach((l, i) => {
    const from = tokens.length;
    const units = romanizeLine(l.text);
    const ut = [];
    units.forEach((u) => {
      const a = tokens.length;
      for (const ch of u.letters) if (VOCAB[ch] !== undefined) tokens.push(VOCAB[ch]);
      if (tokens.length > a) { gaps.add(a); ut.push([a, tokens.length, u]); }
    });
    lineTok.push({ from, to: tokens.length, ut });
  });
  gaps.add(tokens.length);
  const r = forcedAlign(logp, T, V, tokens, 0, { gaps, starPenalty: -4, free: true });
  return lineTok.map(({ from, to, ut }) => {
    if (from === to || r.spans[from][0] === Infinity) return null;
    let sum = 0;
    for (let k = from; k < to; k++) {
      const [f0, f1] = r.spans[k];
      let s = 0; for (let f = f0; f <= f1; f++) s += logp[f * V + tokens[k]];
      sum += s / (f1 - f0 + 1);
    }
    return { start: r.spans[from][0] * FRAME, mean: sum / (to - from), words: ut.map(([a]) => r.spans[a][0] * FRAME) };
  });
}

function compare(lines, live, ref, shift) {
  const rows = lines.map((l, i) => {
    const g = ref[i], t = live.timed.get(i);
    return {
      i, text: l.text.slice(0, 22), lrc: r2(l.start + shift), ref: r2(g?.start), refMean: r2(g?.mean),
      live: r2(t?.start), dLive: g && t ? r2(t.start - g.start) : null, dLrc: g ? r2(l.start + shift - g.start) : null,
      aiVsLrc: t ? r2(t.start - (l.start + shift)) : null, mean: r2(t?.logp), placed: t ? !!t.placed : null,
      why: live.tried.get(i)?.reason ?? null,
    };
  });
  return rows;
}

function summarize(rows) {
  const abs = (k) => rows.filter((r) => r[k] !== null).map((r) => Math.abs(r[k])).sort((a, b) => a - b);
  const q = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * p))] : null);
  const live = abs('dLive'), lrc = abs('dLrc'), ai = abs('aiVsLrc');
  return {
    timed: rows.filter((r) => r.live !== null).length, lines: rows.length,
    ownTimed: rows.filter((r) => r.placed === false).length, placed: rows.filter((r) => r.placed === true).length,
    liveMedian: q(live, 0.5), live90: q(live, 0.9), liveMax: q(live, 1), liveOver05: live.filter((x) => x > 0.5).length,
    lrcMedian: q(lrc, 0.5), lrc90: q(lrc, 0.9), lrcMax: q(lrc, 1), lrcOver05: lrc.filter((x) => x > 0.5).length,
    // AI-timed line starts against the lyric site's timing at the agreed shift
    aiVsLrcMedian: q(ai, 0.5), aiVsLrcMax: q(ai, 1), aiVsLrcOver03: ai.filter((x) => x > 0.3).length, aiVsLrcOver05: ai.filter((x) => x > 0.5).length,
  };
}

let state = null;
window.evalApi = {
  /** Share of 50 ms frames in [from, to) louder than thr (the separated vocals). */
  voiced(from, to, thr = 0.01) {
    const f = state.envelope.filter(([t]) => t >= from && t < to);
    return f.length ? f.filter(([, v]) => v > thr).length / f.length : null;
  },
  /** Live timing as the singer sees it (late arrival): see replayShown. */
  shown(opts = {}) {
    return replayShown(state.lines, state.ems, state.ref, opts);
  },
  /** Re-runs live timing on the cached emissions with LiveTiming options; returns the summary. */
  replay(opts = {}) {
    const live = replay(state.lines, state.ems, opts);
    const rows = compare(state.lines, live, state.ref, live.shift ?? 0);
    return { summary: summarize(rows), rows, shift: live.shift, live };
  },
};

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = {};
  window.evalResult = result;
  try {
    const lines = await loadLines();
    const key = `${AUDIO}`;
    let cached = params.has('fresh') ? null : await cacheGet(key + '#2');
    if (cached) log(`emissions from cache (${cached.ems.length} chunks)`);
    else {
      const t0 = performance.now();
      cached = await computeEmissions();
      await cachePut(key + '#2', cached);
      log(`emissions computed in ${((performance.now() - t0) / 1000).toFixed(0)} s (${cached.ems.length} chunks)`);
    }
    const { ems, envelope } = cached;
    const ref = globalAlign(lines, ems);
    state = { lines, ems, ref, envelope };
    const out = window.evalApi.replay();
    Object.assign(result, out);
    log(`shift ${r2(out.shift)}; ${JSON.stringify(out.summary)}`);
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
