// Dev check: the extension's whole lyrics path on a duet kept locally (dev/media, not in git),
// played back offline as the page would: separation and timing chunk by chunk, voices learned as
// heard, the display rebuilt every 2 s with playback LEAD s behind what the timing has heard, and
// what the two screen places show every 0.1 s. Glitches a singer would see are listed.
// ?wav=media/x.wav&lyrics=media/x-lrclib.json&shift=0.16. Results land in window.duetSim.

import { createEngine } from '../src/audio/engines/ai.js';
import { LiveTiming } from '../src/lyrics/align/live.js';
import { parseLrc, buildLines } from '../src/lyrics/lrc.js';
import { displayLines } from '../src/lyrics/align/display.js';
import { buildSchedule, frameState, showTimes } from '../src/lyrics/schedule.js';
import { AutoSync } from '../src/lyrics/autosync.js';
import { PitchFrames, PrintWindows, voicesFromLines, assignVoices, otherVoiceRuns, heardLine } from '../src/lyrics/voices.js';
import { bracketRanges } from '../src/lyrics/backing.js';
import { cantoneseLetters } from '../src/lyrics/align/cantonese.js';

const SR = 48000, LEAD = 12.5, TICK = 2, STEP = 0.1;
const q = new URLSearchParams(location.search);
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };
const LOW = new Set(['male', 'voice1', 'low']), HIGH = new Set(['female', 'voice2', 'high']);

async function decode(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const b = await new OfflineAudioContext(2, 1, SR).decodeAudioData(buf);
  return [b.getChannelData(0), b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)];
}

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = { glitches: [], frames: [] };
  window.duetSim = result;
  try {
    const fixedShift = Number(q.get('shift') ?? 0);
    const lrc = await (await fetch(q.get('lyrics'))).json();
    const lines = buildLines(parseLrc(lrc.syncedLyrics)).filter((l) => l.text.trim());
    const [L, R] = await decode(q.get('wav'));
    const jy = await (await fetch('../src/lyrics/align/han-jyutping.json')).json();
    const han = (c) => cantoneseLetters(jy[c] || null);
    const live = new LiveTiming(lines, { han, overlapBrackets: true });
    live.shifts = [fixedShift, fixedShift, fixedShift];
    const sync = new AutoSync([]);
    const pitch = new PitchFrames(), prints = new PrintWindows();
    let centres = null, shown = null, schedule = null;
    live.voiceRuns = (i, from, to) => {
      const s = lines[i]?.singer;
      if (!centres || !s) return null;
      const own = LOW.has(s) ? centres.low : HIGH.has(s) ? centres.high : null;
      return own === null ? null : otherVoiceRuns(pitch, from, to, { own, other: own === centres.low ? centres.high : centres.low });
    };
    const spans = () => lines.map((l, i) => (shown?.[i] ? [shown[i].start, shown[i].end] : [l.start + (live.shift ?? fixedShift), l.end + (live.shift ?? fixedShift)]));
    const updateVoices = (now) => {
      const sp = spans();
      const feats = sp.map(([a, b]) => heardLine(pitch, q.get('prints') === '0' ? null : prints, a, b));
      const v = voicesFromLines(feats, { bracket: lines.map((l) => bracketRanges(l.text).length > 0) });
      centres = v.centres;
      const shownFrom = shown ? showTimes(shown) : showTimes(lines.map((l, i) => ({ ...l, start: sp[i][0], end: sp[i][1], words: undefined })));
      const guard = sp.map(([a, b], i) => [Math.min(a, (shownFrom.get(i) ?? a) + 0.3), b]);
      const labels = assignVoices({ current: lines.map((l) => l.singer ?? null), voice: v.voice, spans: guard, now });
      // (trace: what each line had when it was fixed: its first tick past its guard)
      guard.forEach(([g], i) => { if (now >= g - 0.3 && !(result.fixed ??= {})[i]) result.fixed[i] = { now, g: +g.toFixed(2), span: sp[i].map((x) => +x.toFixed(2)), heard: +pitch.heardUntil.toFixed(2), feat: !!feats[i], v: v.voice[i], centres: !!v.centres, label: labels[i] }; });
      let changed = false;
      lines.forEach((l, i) => {
        if ((l.singer ?? null) !== labels[i]) changed = true;
        if (labels[i]) l.singer = labels[i]; else delete l.singer;
        if (shown?.[i] && labels[i]) shown[i].singer = labels[i];
      });
      if (changed && shown) schedule = buildSchedule(shown); // as the page does
    };
    const updateDisplay = (now) => {
      if (!live.timed.size) return;
      const shift = live.shift ?? live.shifts.at(-1) ?? fixedShift;
      shown = displayLines(lines, live.timed, shift, { shown, now, level: (t) => sync.level(t) });
      schedule = buildSchedule(shown);
    };
    const engine = await createEngine({ sampleRate: SR });
    const worker = new Worker(new URL('../src/audio/aligner-worker.js', import.meta.url), { type: 'module' });
    const pending = new Map();
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') pending.get('ready')?.();
      if (m.type === 'emissions') pending.get(m.id)?.(m);
    };
    const ready = new Promise((r) => pending.set('ready', r));
    worker.postMessage({ type: 'init' });
    await ready;
    // voice prints, as the extension takes them (audio/voice-worker.js; ?prints=0 leaves them out)
    const pw = new Worker(new URL('../src/audio/voice-worker.js', import.meta.url), { type: 'module' });
    await new Promise((res, rej) => {
      pw.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') res();
        else if (m.type === 'failed') rej(new Error(`voice prints: ${m.reason}`));
        else if (m.type === 'prints') { result.prints = (result.prints ?? 0) + m.windows.length; prints.add(m.windows.map((w) => ({ t: m.epochMs / 1000 + w.t, emb: w.emb }))); }
      };
      pw.postMessage({ type: 'init' });
    });
    log('voice prints ready');
    const n = engine.chunkSize, dly = engine.outputDelaySamples;
    const chunks = Math.ceil((L.length + dly) / n);
    let id = 0, now = 0, nextTick = 0;
    let prev = [null, null];
    const seen = new Map(); // key → first frame
    const glitch = (t, kind, detail) => result.glitches.push({ t: +t.toFixed(1), kind, ...detail });
    for (let k = 0; k < chunks; k++) {
      const l = new Float32Array(n), r = new Float32Array(n);
      l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
      r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
      const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
      const s0 = (k * n - dly) / SR;
      const ev = out.envelope;
      sync.add(Array.from(ev.values, (v, j) => ({ t: s0 + j * ev.frameSec, v })));
      pitch.add(Array.from(ev.voice.pitch, (hz, j) => ({ t: s0 + j * ev.frameSec, hz, dip: ev.voice.dip[j], tone: hz > 0 ? ev.voice.tone.subarray(j * 12, j * 12 + 12) : null, lift: ev.voice.lift[j], shr: ev.voice.shr[j] })));
      if (out.speech) {
        const copy = out.speech.slice();
        pw.postMessage({ type: 'audio', audio: copy, rate: out.speechRate, epochMs: s0 * 1000 }, [copy.buffer]);
        const myId = ++id;
        const m = await new Promise((res) => {
          pending.set(myId, res);
          worker.postMessage({ type: 'emit', id: myId, audio: out.speech, rate: out.speechRate, epochMs: s0 * 1000 }, [out.speech.buffer]);
        });
        if (!m.error) { live.addEmissions({ t0: m.epochMs / 1000, frameSec: m.frameSec, T: m.T, V: m.V, data: m.data }); live.run(); updateDisplay(now); }
      }
      // playback, LEAD s behind what's been heard
      const until = ((k + 1) * n - dly) / SR - LEAD;
      for (; now <= until; now = +(now + STEP).toFixed(2)) {
        if (now >= nextTick) { updateVoices(now); live.run(); updateDisplay(now); nextTick += TICK; }
        else if (Math.round(now * 10) % 5 === 0) updateVoices(now); // as the page: every 0.5 s (VOICES_EVERY_MS)
        if (!schedule) continue;
        const slots = frameState(schedule, now).slots.map((s, slot) => s && {
          slot, index: s.index, text: s.text, done: s.sweep.charIndex + s.sweep.charFraction, pair: s.pair, label: s.label, singer: s.singer,
        });
        result.frames.push([now, slots.map((s) => s && [s.index, s.pair ? 1 : 0, +s.done.toFixed(2), s.label, s.singer])]);
        for (const s of slots) {
          if (!s) continue;
          const key = `${s.index}:${s.text}`;
          if (!seen.has(key)) { seen.set(key, now); if (!s.pair) (result.firstSinger ??= {})[s.index] ??= s.singer ?? null; if (s.done > 0.05) glitch(now, 'appeared late', { index: s.index, done: +s.done.toFixed(2), of: s.text.length }); }
          const before = prev.find((p) => p && p.index === s.index && p.text === s.text);
          if (before && before.slot !== s.slot) glitch(now, 'changed place', { index: s.index });
          const same = prev[s.slot];
          if (same && same.index === s.index && same.text !== s.text) glitch(now, 'text changed', { index: s.index, from: same.text.length, to: s.text.length });
          if (same && same.index === s.index && same.text === s.text && s.done < same.done - 0.05) glitch(now, 'swept back', { index: s.index, from: +same.done.toFixed(2), to: +s.done.toFixed(2) });
          if (same && same.index === s.index && same.text === s.text && same.label !== s.label) glitch(now, 'label changed', { index: s.index, from: same.label, to: s.label });
        }
        // a timed line being sung but not on screen
        shown?.forEach((ln, i) => {
          if (!ln?.timed || !ln.words?.length) return;
          const a = Math.min(...ln.words.map((w) => w.start)), b = Math.max(...ln.words.map((w) => w.end));
          if (now >= a + 0.2 && now < b - 0.2 && !slots.some((s) => s && s.index === i)) glitch(now, 'sung but not shown', { index: i });
        });
        // a part gone from the screen before its sweep finished
        for (const p of prev) {
          if (!p || slots.some((s) => s && s.index === p.index && s.text === p.text)) continue;
          const len = [...p.text.replace(/\s/g, '')].length;
          if (p.done < len - 0.5) glitch(now, 'gone before sung', { index: p.index, done: +p.done.toFixed(2), of: len, pair: p.pair });
          const from = seen.get(`${p.index}:${p.text}`);
          if (now - from < 1) glitch(now, 'flashed up', { index: p.index, sec: +(now - from).toFixed(1) });
        }
        prev = slots;
      }
      if (k % 10 === 0) log(`at ${now.toFixed(0)} s`);
    }
    const appeared = new Set([...seen.keys()].map((k) => Number(k.split(':')[0])));
    lines.forEach((l, i) => { if (!appeared.has(i) && l.start + fixedShift < now) glitch(l.start + fixedShift, 'never shown', { index: i }); });
    // collapse runs of the same glitch on the same line
    const runs = [];
    for (const g of result.glitches) {
      const last = runs.at(-1);
      if (last && last.kind === g.kind && last.index === g.index && g.t - last.to <= 0.15) { last.to = g.t; continue; }
      runs.push({ ...g, to: g.t });
    }
    result.summary = runs;
    result.printWindows = prints.windows; // (what the voice worker heard, for dev/gender-prints.mjs)
    result.shown = shown?.map((l, i) => l?.timed ? [i, +l.start.toFixed(2), +l.end.toFixed(2), l.singer ?? null, (l.words || []).filter((w) => w.overlap).length] : [i, null]);
    result.singers = lines.map((l) => l.singer ?? null);
    result.spans = lines.map((l, i) => (shown?.[i]?.timed ? [+shown[i].start.toFixed(2), +shown[i].end.toFixed(2)] : null));
    if (q.get('save')) await fetch(`media/${q.get('save')}-sim.json`, { method: 'PUT', body: JSON.stringify(result) });
    log(`${runs.length} glitches, ${result.prints ?? 0} voice prints`);
    for (const g of runs) log(JSON.stringify(g));
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
