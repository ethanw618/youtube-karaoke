// Dev check: Cantonese spellings vs Mandarin on a real song kept locally (dev/media, not in git),
// fed the same model output and scored as the extension's reading race scores them
// (LiveTiming#score: mean letter log-prob of each line aligned; and lines timed).
// ?wav=media/x.wav&lyrics=media/x-lrclib.json&shift=0.16. Results land in window.readingCheck.

import { createEngine } from '../src/audio/engines/ai.js';
import { LiveTiming } from '../src/lyrics/align/live.js';
import { parseLrc, buildLines } from '../src/lyrics/lrc.js';

const SR = 48000;
const q = new URLSearchParams(location.search);
const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += `\n${m}`; console.log(m); };

async function decode(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const b = await new OfflineAudioContext(2, 1, SR).decodeAudioData(buf);
  return [b.getChannelData(0), b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)];
}

// respellings of the Cantonese table's syllables (already j→y, z→j, c→ch)
const RULES = {
  aa: (s) => s.replace(/aa/g, 'a'),
  eoi: (s) => s.replace(/eoi/g, 'ui').replace(/eon/g, 'un').replace(/eot/g, 'ut'),
  eo_o: (s) => s.replace(/eo/g, 'o').replace(/oe/g, 'o'),
  eo_eu: (s) => s.replace(/eo/g, 'eu').replace(/oe/g, 'eu'),
  stops: (s) => s.replace(/([aeiou])[ptk]$/, '$1'),
  yu_u: (s) => s.replace(/^([^aeiou]+)yu/, '$1u'),
  ing: (s) => s.replace(/ing$/, 'eng').replace(/ik$/, 'ek'),
  ung: (s) => s.replace(/ung$/, 'ong').replace(/uk$/, 'ok'),
};

document.getElementById('run').addEventListener('click', async () => {
  logEl.textContent = '';
  const result = {};
  window.readingCheck = result;
  try {
    const shift = Number(q.get('shift') ?? 0);
    const lrc = await (await fetch(q.get('lyrics'))).json();
    const lines = buildLines(parseLrc(lrc.syncedLyrics)).filter((l) => l.text.trim());
    const [L, R] = await decode(q.get('wav'));
    const jy = await (await fetch('../src/lyrics/align/han-jyutping.json')).json();
    const py = await (await fetch('../src/lyrics/align/han-pinyin.json')).json();
    const cant = (rules) => (ch) => { let s = jy[ch]; if (!s) return null; for (const r of rules) s = RULES[r](s); return s; };
    const variants = {
      mandarin: (ch) => py[ch] || null,
      cantonese: cant([]),
      aa: cant(['aa']), eoi: cant(['eoi']), eo_o: cant(['eo_o']), eo_eu: cant(['eo_eu']), stops: cant(['stops']), yu_u: cant(['yu_u']),
      ing: cant(['ing']), ung: cant(['ung']),
      all_o: cant(['aa', 'eoi', 'eo_o', 'stops']),
      all6: cant(['aa', 'eoi', 'eo_o', 'ing', 'ung', 'stops']),
      all7: cant(['aa', 'eoi', 'eo_o', 'ing', 'ung', 'stops', 'yu_u']),
      all6_keepstops: cant(['aa', 'eoi', 'eo_o', 'ing', 'ung']),
    };
    const lives = Object.fromEntries(Object.entries(variants).map(([k, han]) => {
      const live = new LiveTiming(lines, { han });
      live.shifts = [shift, shift, shift];
      return [k, live];
    }));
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
    const n = engine.chunkSize, dly = engine.outputDelaySamples;
    const chunks = Math.ceil((L.length + dly) / n);
    let id = 0, nextRun = 2;
    for (let k = 0; k < chunks; k++) {
      const l = new Float32Array(n), r = new Float32Array(n);
      l.set(L.subarray(k * n, Math.min((k + 1) * n, L.length)));
      r.set(R.subarray(k * n, Math.min((k + 1) * n, R.length)));
      const out = await engine.processChunk({ left: l, right: r }, { strength: 1 });
      const s0 = k * n - dly;
      if (out.speech) {
        const myId = ++id;
        const m = await new Promise((res) => {
          pending.set(myId, res);
          worker.postMessage({ type: 'emit', id: myId, audio: out.speech, rate: out.speechRate, epochMs: (s0 / SR) * 1000 }, [out.speech.buffer]);
        });
        if (!m.error) for (const live of Object.values(lives)) live.addEmissions({ t0: m.epochMs / 1000, frameSec: m.frameSec, T: m.T, V: m.V, data: m.data });
      }
      const tNow = ((k + 1) * n - dly) / SR;
      while (nextRun <= tNow) { for (const live of Object.values(lives)) live.run(); nextRun += 2; }
      if (k % 10 === 0) log(`separated ${tNow.toFixed(0)} s`);
    }
    result.variants = Object.fromEntries(Object.entries(lives).map(([k, live]) => {
      const timed = [...live.timed.values()];
      return [k, { mean: +(live.score.sum / live.score.n).toFixed(3), n: live.score.n, timed: timed.length,
        timedMean: timed.length ? +(timed.reduce((a, t) => a + t.logp, 0) / timed.length).toFixed(3) : null }];
    }));
    for (const [k, v] of Object.entries(result.variants)) log(`${k}: ${JSON.stringify(v)}`);
  } catch (err) {
    result.error = String(err && err.stack || err);
    log(`ERROR: ${result.error}`);
  }
  result.done = true;
});
