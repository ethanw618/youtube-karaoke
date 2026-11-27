// Dev check for duets, on a real song kept locally (dev/media, not in git): the extension's
// separation on the whole song, then per lyric line what tells the two singers apart (pitch,
// how cleanly periodic the voice is, brightness), and whether a bracketed part sung over the main
// line can be timed on its own. Results land in window.duetCheck.
// ?wav=media/x.wav&lyrics=media/x-lrclib.json&shift=0.16

import { createEngine } from '../src/audio/engines/ai.js';
import { LiveTiming } from '../src/lyrics/align/live.js';
import { forcedAlign } from '../src/lyrics/align/ctc-align.js';
import { romanizeLine } from '../src/lyrics/align/romanize.js';
import { VOCAB } from '../src/lyrics/align/live.js';
import { parseLrc, buildLines } from '../src/lyrics/lrc.js';
import { voicesFromPitch, voicesFromLines, PitchFrames, otherVoiceRuns } from '../src/lyrics/voices.js';
import { voiceFrames } from '../src/audio/ai/pitch.js';
import { cantoneseLetters } from '../src/lyrics/align/cantonese.js';

const SR = 48000;
const q = new URLSearchParams(location.search);
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * p)] : null; };

async function decode(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const b = await new OfflineAudioContext(2, 1, SR).decodeAudioData(buf);
  return [b.getChannelData(0), b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)];
}

/** YIN per 0.05 s frame on mono x (12 kHz): f0 (0 if none) and the dip depth (lower = cleaner). */
function yinFrames(x, rate) {
  const step = 4, sr = rate / step, n = Math.floor(x.length / step), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < step; k++) s += x[i * step + k]; y[i] = s / step; }
  const W = Math.round(0.03 * sr), minLag = Math.floor(sr / 1000), maxLag = Math.ceil(sr / 70);
  const hop = Math.round(0.05 * sr), out = [];
  const d = new Float32Array(maxLag + 2);
  for (let a = 0; a + W + maxLag + 1 < n; a += hop) {
    let e = 0; for (let i = a; i < a + W; i++) e += y[i] * y[i];
    const rms = Math.sqrt(e / W);
    if (rms < 0.01) { out.push({ f0: 0, dip: 1, rms }); continue; }
    let run = 0; d[0] = 1;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      let s = 0; for (let i = a; i < a + W; i++) { const v = y[i] - y[i + tau]; s += v * v; }
      run += s; d[tau] = run > 0 ? (s * tau) / run : 1;
    }
    let tau = -1, best = 1, bestT = -1;
    for (let t = minLag; t <= maxLag; t++) {
      if (d[t] < best) { best = d[t]; bestT = t; }
      if (tau < 0 && d[t] < 0.15) { while (t + 1 <= maxLag && d[t + 1] < d[t]) t++; tau = t; }
    }
    out.push({ f0: tau > 0 ? sr / tau : 0, dip: tau > 0 ? d[tau] : best, rms });
  }
  return out;
}

/** Spectral centroid (Hz) per 0.05 s frame: a rough brightness of the voice. */
function centroids(x, rate) {
  const N = 1024, hop = Math.round(0.05 * rate), out = [];
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let a = 0; a + N < x.length; a += hop) {
    for (let i = 0; i < N; i++) { re[i] = x[a + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
    fft(re, im);
    let num = 0, den = 0;
    for (let k = 1; k < N / 2; k++) { const m = Math.hypot(re[k], im[k]); num += m * (k * rate) / N; den += m; }
    out.push(den > 0 ? num / den : 0);
  }
  return out;
}
/** Mean MFCCs (1..12) per 0.05 s frame: the voice's tone colour, mostly apart from its pitch. */
function mfccFrames(x, rate) {
  const N = 1024, hop = Math.round(0.05 * rate), B = 26, out = [];
  const mel = (f) => 2595 * Math.log10(1 + f / 700), inv = (m) => 700 * (10 ** (m / 2595) - 1);
  const edges = Array.from({ length: B + 2 }, (_, k) => inv(mel(100) + ((mel(8000) - mel(100)) * k) / (B + 1)));
  const bin = (f) => Math.round((f * N) / rate);
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let a = 0; a + N < x.length; a += hop) {
    for (let i = 0; i < N; i++) { re[i] = x[a + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
    fft(re, im);
    const e = [];
    for (let b = 0; b < B; b++) {
      const lo = bin(edges[b]), mid = bin(edges[b + 1]), hi = bin(edges[b + 2]);
      let s = 0;
      for (let k = lo; k <= hi; k++) {
        const w = k <= mid ? (k - lo) / Math.max(1, mid - lo) : (hi - k) / Math.max(1, hi - mid);
        s += w * (re[k] * re[k] + im[k] * im[k]);
      }
      e.push(Math.log(s + 1e-10));
    }
    const c = [];
    for (let j = 1; j <= 12; j++) { let v = 0; for (let b = 0; b < B; b++) v += e[b] * Math.cos((Math.PI * j * (b + 0.5)) / B); c.push(v); }
    out.push(c);
  }
  return out;
}

/** 16-bit PCM WAV of the channels. */
function wav16(chs, rate) {
  const n = chs[0].length, c = chs.length, buf = new ArrayBuffer(44 + n * c * 2), v = new DataView(buf);
  const str = (o, t) => [...t].forEach((ch, k) => v.setUint8(o + k, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * c * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, c, true); v.setUint32(24, rate, true); v.setUint32(28, rate * c * 2, true);
  v.setUint16(32, c * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * c * 2, true);
  for (let i = 0, o = 44; i < n; i++) for (let k = 0; k < c; k++, o += 2) v.setInt16(o, Math.max(-1, Math.min(1, chs[k][i])) * 32767, true);
  return buf;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      const ur = re[i + k], ui = im[i + k];
      const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi, vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
      re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
    }
  }
}

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = {};
  window.duetCheck = result;
  try {
    const auto = q.get('shift') === 'auto'; // let the timing model find the offset itself
    let shift = auto ? 0 : Number(q.get('shift') ?? 0);
    const upTo = Number(q.get('to') ?? 1e9);
    const lrc = await (await fetch(q.get('lyrics'))).json();
    const lines = buildLines(parseLrc(lrc.syncedLyrics)).filter((l) => l.text.trim());
    const [L0, R0] = await decode(q.get('wav'));
    const len = Math.min(L0.length, Math.round(upTo * SR));
    const L = L0.subarray(0, len), R = R0.subarray(0, len);
    log(`${lines.length} lines, ${(len / SR).toFixed(1)} s of audio`);
    const engine = await createEngine({ sampleRate: SR });
    // the song's own language's readings (?lang=mandarin for Mandarin; Cantonese by default)
    const readings = await (await fetch(`../src/lyrics/align/han-${q.get('lang') === 'mandarin' ? 'pinyin' : 'jyutping'}.json`)).json();
    const han = q.get('lang') === 'mandarin' ? (c) => readings[c] || null : (c) => cantoneseLetters(readings[c] || null);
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
    const live = new LiveTiming(lines.map((l) => ({ ...l, start: l.start, end: l.end })), { han, overlapBrackets: true });
    if (!auto) live.shifts = [shift, shift, shift];
    // as the page does live: voices learned chunk by chunk, and the other voice's stretches given
    // to the timing model for bracketed parts (main.js updateVoices / voiceRunsFor)
    const livePitch = new PitchFrames();
    let liveVoice = [], liveCentres = null;
    live.voiceRuns = (i, from, to) => {
      const sg = liveVoice[i];
      if (!liveCentres || (sg !== 'low' && sg !== 'high')) return null;
      const own = sg === 'low' ? liveCentres.low : liveCentres.high;
      return otherVoiceRuns(livePitch, from, to, { own, other: sg === 'low' ? liveCentres.high : liveCentres.low });
    };
    const n = engine.chunkSize, dly = engine.outputDelaySamples;
    const voc = new Float32Array(len), vocL = new Float32Array(len), vocR = new Float32Array(len);
    let id = 0, nextRun = 2;
    const chunks = Math.ceil((len + dly) / n);
    for (let k = 0; k < chunks; k++) {
      const l = new Float32Array(n), r = new Float32Array(n);
      l.set(L.subarray(k * n, Math.min((k + 1) * n, len)));
      r.set(R.subarray(k * n, Math.min((k + 1) * n, len)));
      const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
      const s0 = k * n - dly;
      for (let i = 0; i < n; i++) { const j = s0 + i; if (j >= 0 && j < len) { vocL[j] = out.vocals.left[i]; vocR[j] = out.vocals.right[i]; voc[j] = (vocL[j] + vocR[j]) / 2; } }
      if (out.speech) {
        const myId = ++id;
        const m = await new Promise((res) => {
          pending.set(myId, res);
          worker.postMessage({ type: 'emit', id: myId, audio: out.speech, rate: out.speechRate, epochMs: (s0 / SR) * 1000 }, [out.speech.buffer]);
        });
        if (!m.error) live.addEmissions({ t0: m.epochMs / 1000, frameSec: m.frameSec, T: m.T, V: m.V, data: m.data });
      }
      const ev = out.envelope?.voice;
      if (ev) livePitch.add(Array.from(ev.pitch, (hz, j) => ({ t: s0 / SR + j * 0.05, hz, dip: ev.dip[j], tone: hz > 0 ? ev.tone.subarray(j * 12, j * 12 + 12) : null })));
      const fl = lines.map((l, i) => { const t = live.timed.get(i); const a = t ? t.start : l.start + shift, b = t ? t.end : l.end + shift;
        return b <= livePitch.heardUntil ? livePitch.features(a, b) : null; });
      const vv = voicesFromLines(fl, { bracket: lines.map((l) => /[(（]/.test(l.text)) });
      vv.voice.forEach((x, i) => { if (x) liveVoice[i] = x; });
      liveCentres = vv.centres ?? liveCentres;
      const tNow = ((k + 1) * n - dly) / SR;
      while (nextRun <= tNow) { live.run(); nextRun += 2; }
      if (auto && live.shift !== null) shift = live.shift;
      if (k % 10 === 0) log(`separated ${tNow.toFixed(0)} s (shift ${shift.toFixed(2)})`);
    }
    result.shift = shift;
    // per line features (video time = album + shift; AI timing where it timed the line)
    const yf = yinFrames(voc, SR), cf = centroids(voc, SR);
    result.lines = lines.map((l, i) => {
      const t = live.timed.get(i);
      const a = t ? t.start : l.start + shift, b = t ? t.end : l.end + shift;
      const fr = [], cs = [];
      for (let k = Math.ceil(a / 0.05); k < b / 0.05 && k < yf.length; k++) {
        if (yf[k].f0 > 0) fr.push(yf[k]);
        if (yf[k].rms > 0.02 && cf[k]) cs.push(cf[k]);
      }
      const f0s = fr.map((x) => x.f0);
      // jumps between neighbouring pitched frames of more than 5 semitones (two voices, or octave errors)
      let jumps = 0, pairs = 0;
      for (let k = Math.ceil(a / 0.05); k < b / 0.05 - 1 && k + 1 < yf.length; k++) {
        if (yf[k].f0 > 0 && yf[k + 1].f0 > 0) { pairs++; if (Math.abs(Math.log2(yf[k + 1].f0 / yf[k].f0)) > 5 / 12) jumps++; }
      }
      const bracket = /[(（]/.test(l.text);
      return {
        i, a: +a.toFixed(2), b: +b.toFixed(2), timed: !!t, bracket,
        f0: Math.round(median(f0s) ?? 0), f0lo: Math.round(pct(f0s, 0.2) ?? 0), f0hi: Math.round(pct(f0s, 0.8) ?? 0),
        pitched: +(fr.length / Math.max(1, Math.round((b - a) / 0.05))).toFixed(2),
        dip: +(median(fr.map((x) => x.dip)) ?? 1).toFixed(3), jumps: +(jumps / Math.max(1, pairs)).toFixed(2),
        bright: Math.round(median(cs) ?? 0),
      };
    });
    // each line's share of pitched frames nearer the low voice's typical pitch, and the high one's
    const voice = voicesFromPitch(result.lines.map((r) => r.f0 || null));
    const gm = (xs) => Math.exp(xs.reduce((a, b) => a + Math.log(b), 0) / xs.length);
    const lowC = gm(result.lines.filter((r, i) => voice[i] === 'low').map((r) => r.f0));
    const highC = gm(result.lines.filter((r, i) => voice[i] === 'high').map((r) => r.f0));
    result.centers = [Math.round(lowC), Math.round(highC)];
    result.lines.forEach((r, i) => {
      let lo = 0, hi = 0;
      for (let k = Math.ceil(r.a / 0.05); k < r.b / 0.05 && k < yf.length; k++) {
        const f = yf[k].f0;
        if (!(f > 0)) continue;
        if (Math.abs(Math.log(f / lowC)) < Math.abs(Math.log(f / highC))) lo++; else hi++;
      }
      r.voice = voice[i];
      r.lowShare = +(lo / Math.max(1, lo + hi)).toFixed(2);
    });
    // tone colour: each line's mean MFCCs over its loud frames, compared with the clearly low and
    // clearly high lines' (by pitch), for the lines whose pitch is in between
    const mf = mfccFrames(voc, SR);
    const lineMf = result.lines.map((r) => {
      const acc = new Array(12).fill(0); let n2 = 0;
      for (let k = Math.ceil(r.a / 0.05); k < r.b / 0.05 && k < mf.length; k++) {
        if (!(yf[k]?.f0 > 0)) continue;
        mf[k].forEach((v, j) => { acc[j] += v; }); n2++;
      }
      return n2 ? acc.map((v) => v / n2) : null;
    });
    const all = lineMf.filter(Boolean), mu = new Array(12).fill(0), sd = new Array(12).fill(0);
    all.forEach((c) => c.forEach((v, j) => { mu[j] += v / all.length; }));
    all.forEach((c) => c.forEach((v, j) => { sd[j] += (v - mu[j]) ** 2 / all.length; }));
    const z = (c) => c.map((v, j) => (v - mu[j]) / Math.sqrt(sd[j] || 1));
    const clearLow = (r) => r.f0 > 0 && r.f0 < 200 && r.f0 > 110 && r.jumps < 0.1;
    const clearHigh = (r) => r.f0 > 280 && r.jumps < 0.1;
    const cen = (pred) => { const xs = result.lines.map((r, i) => (pred(r) && lineMf[i] ? z(lineMf[i]) : null)).filter(Boolean); return xs.length ? xs[0].map((_, j) => xs.reduce((a, x) => a + x[j], 0) / xs.length) : null; };
    const cLow = cen(clearLow), cHigh = cen(clearHigh);
    const dist = (a, b) => Math.sqrt(a.reduce((s2, v, j) => s2 + (v - b[j]) ** 2, 0));
    result.lines.forEach((r, i) => {
      if (!lineMf[i] || !cLow || !cHigh) return;
      const v = z(lineMf[i]);
      r.tone = +(dist(v, cHigh) - dist(v, cLow)).toFixed(2); // > 0: sounds like the low voice
    });
    result.toneTrain = [result.lines.filter(clearLow).length, result.lines.filter(clearHigh).length];
    // bracketed parts: aligned alone over their line's span, and as a control over the line before
    result.brackets = [];
    const FR = 0.02;
    const alignAlone = (text, a, b) => {
      const units = romanizeLine(text, { han });
      const tokens = [], gaps = new Set();
      for (const u of units) { if (!u.letters) continue; gaps.add(tokens.length); for (const c of u.letters) if (VOCAB[c] !== undefined) tokens.push(VOCAB[c]); }
      gaps.add(tokens.length);
      const k0 = Math.round(a / FR), T = Math.round((b - a) / FR), V = live.V;
      const lp = new Float32Array(T * V);
      for (let i = 0; i < T; i++) {
        const row = live.frames.get(k0 + i);
        if (row) { for (let v = 0; v < V; v++) lp[i * V + v] = -row[v] / 10; lp[i * V] -= 3; } else { lp.fill(-12, i * V, (i + 1) * V); lp[i * V] = -3; }
      }
      const r = forcedAlign(lp, T, V, tokens, 0, { gaps, starPenalty: -4, free: true });
      if (!r) return null;
      let sum = 0, nn = 0;
      for (let k = 0; k < tokens.length; k++) {
        const [f0, f1] = r.spans[k]; if (f0 === Infinity) continue;
        let s = 0; for (let f = f0; f <= f1; f++) s += lp[f * V + tokens[k]]; sum += s / (f1 - f0 + 1); nn++;
      }
      const sp = r.spans.filter(([f]) => f !== Infinity);
      return { mean: +(sum / Math.max(1, nn)).toFixed(2), start: sp.length ? +(a + sp[0][0] * FR).toFixed(2) : null, end: sp.length ? +(a + (sp.at(-1)[1] + 1) * FR).toFixed(2) : null, letters: tokens.length, found: nn };
    };
    lines.forEach((l, i) => {
      const m = l.text.match(/[(（]([^)）]*)[)）]/);
      if (!m) return;
      const row = result.lines[i];
      const own = alignAlone(m[1], row.a - 0.5, row.b + 1.5);
      const wide = alignAlone(m[1], row.a - 3, row.b + 1.5); // may it start before the main line?
      // compact: the best stretch of per-syllable length u (as the extension searches)
      const units = romanizeLine(m[1], { han }).filter((x) => x.letters).length;
      const compact = {};
      for (const u of [0.6, 0.8, 1.2]) {
        const len = units * u + 0.5;
        let best = null;
        for (let s0 = row.a - 3; s0 + len <= row.b + 1.5 + 1e-6; s0 += 0.25) {
          const x = alignAlone(m[1], s0, s0 + len);
          if (x && x.found === x.letters && (!best || x.mean > best.mean)) best = x;
        }
        compact[u] = best && [best.mean, best.start, best.end];
      }
      const prev = result.lines[i - 1];
      const control = prev ? alignAlone(m[1], prev.a, prev.b) : null;
      const mainTimed = live.timed.get(i);
      const mainWords = mainTimed?.words?.filter((w) => !w.bracket) ?? [];
      result.brackets.push({ i, line: [row.a, row.b], mainEnd: mainWords.length ? +mainWords.at(-1).end.toFixed(2) : null, own, wide, control, compact });
    });
    // the extension's own measures and rules (audio/ai/pitch.js, lyrics/voices.js)
    const vf = voiceFrames(voc, voc, Math.round(0.05 * SR), SR);
    const pf = new PitchFrames();
    pf.add(Array.from(vf.pitch, (hz, k) => ({ t: k * 0.05, hz, dip: vf.dip[k], tone: hz > 0 ? vf.tone.subarray(k * 12, k * 12 + 12) : null })));
    const feats = result.lines.map((r) => pf.features(r.a, r.b));
    const ext = voicesFromLines(feats, { bracket: result.lines.map((r) => r.bracket) });
    result.lines.forEach((r, i) => { r.ext = ext.voice[i]; r.extTone = ext.tone[i]; r.extDip = feats[i]?.dip; r.extPitched = feats[i]?.pitched; });
    // where the other voice is heard around each bracketed line: frames whose pitch is nearer the
    // other voice's typical pitch, or unclean (two voices), in runs (gaps ≤ 0.3 s merged)
    const gm2 = (xs) => Math.exp(xs.reduce((a, b) => a + Math.log(b), 0) / xs.length);
    const lowC2 = gm2(result.lines.filter((r) => r.ext === 'low').map((r) => r.f0));
    const highC2 = gm2(result.lines.filter((r) => r.ext === 'high').map((r) => r.f0));
    result.otherRuns = result.lines.filter((r) => r.bracket).map((r) => {
      const other = r.ext === 'low' ? highC2 : lowC2, own = r.ext === 'low' ? lowC2 : highC2;
      const runs = [];
      for (let k = Math.ceil((r.a - 1) / 0.05); k < (r.b + 1.5) / 0.05 && k < vf.pitch.length; k++) {
        const hz = vf.pitch[k], d = vf.dip[k];
        const isOther = hz > 0 && (Math.abs(Math.log(hz / other)) < Math.abs(Math.log(hz / own)) || d >= 0.05);
        if (!isOther) continue;
        const t = k * 0.05, last = runs.at(-1);
        if (last && t - last[1] <= 0.3) last[1] = t + 0.05; else runs.push([t, t + 0.05]);
      }
      return { i: r.i, main: r.ext, line: [r.a, r.b], runs: runs.filter(([x, y]) => y - x >= 0.3).map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]) };
    });
    // the extension's bracket timing (overlapBrackets): bracketed syllables vs the main part
    result.extBrackets = lines.map((l, i) => {
      const t = live.timed.get(i);
      if (!t || !/[(（]/.test(l.text)) return null;
      const main = t.words.filter((w) => !w.overlap), br = t.words.filter((w) => w.overlap);
      return { i, main: main.length ? [+main[0].start.toFixed(2), +main.at(-1).end.toFixed(2)] : null,
        bracket: br.map((w) => [+w.start.toFixed(2), +w.end.toFixed(2)]) };
    }).filter(Boolean);
    // ?save=name: the separated vocals (stereo WAV) and these results into dev/media, for offline study
    if (q.get('save')) {
      const name = q.get('save');
      await fetch(`media/${name}-vocals.wav`, { method: 'PUT', body: wav16([vocL, vocR], SR) });
      await fetch(`media/${name}-check.json`, { method: 'PUT', body: JSON.stringify({ ...result, texts: lines.map((l) => l.text) }) });
      log(`saved media/${name}-vocals.wav and media/${name}-check.json`);
    }
    for (const r of result.lines) log(JSON.stringify(r));
    for (const r of result.brackets) log(`bracket ${JSON.stringify(r)}`);
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
