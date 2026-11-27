// Module Worker that loads and runs a buffered engine.
//   main → worker: { type: 'init', module, sampleRate, options? }  loads the engine (may take a while:
//                  model download); options go to the engine's createEngine
//                  { type: 'connect' } + MessagePort      attaches an engine-host worklet
//   worker → main: { type: 'progress', phase, fraction } | { type: 'ready', ... } | { type: 'failed', reason }
//                  { type: 'envelope', frameSec, values, contextTime, inputStart, outputDelaySamples, sampleRate }
//   port ↔ worklet: 'config' / 'chunk' / 'out' (chunks processed strictly in order; 'out' may carry
//                  the separated vocals and the strength used, for re-mixing at play time)
//
// A queued song's start, separated ahead of time, so skipping to it needn't wait a look-ahead:
//   main → worker: { type: 'pre', id, left, right, rate }   its first seconds (captured muted by the
//                  tab); separated one segment after each live chunk, so the live audio keeps its margin
//                  { type: 'pre-status', id, reqId }        → { type: 'pre-status', reqId, ready }
//                  { type: 'prefill', id, reqId }           → the worklet starts its output with it
//                  → { type: 'prefilled', reqId, ok, startSec }: startSec, where the song's hidden copy
//                  must start playing for the live output to carry on from it

let engine = null;
let sampleRate = 48000;
let queue = Promise.resolve();
let lastGeneration = null;
let port = null; // the attached worklet's

const PRE_KEEP = 3; // songs' starts kept
const PRE_FADE_AT_SEC = 0.5, PRE_FADE_SEC = 0.25; // after the look-ahead: the crossfade to the live output
const preJobs = []; // { id, sep, l, r, pos, out } being separated
const preCache = new Map(); // id → { left, right, vocL, vocR, strength } separated, from the song's start
const prefillWaits = new Map(); // reqId → startSec, until the worklet says it has that prefill

/** Linear resampling (the tab's capture and the engine may run at different rates). */
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i * from / to, k = Math.floor(t), f = t - k;
    y[i] = (x[k] ?? 0) * (1 - f) + (x[k + 1] ?? x[k] ?? 0) * f;
  }
  return y;
}

/** One segment of the oldest song start waiting (after a live chunk, so never two in a row). */
async function preStep() {
  const job = preJobs[0];
  if (!job || !engine) return;
  const { stride, overlap } = job.sep;
  const take = (x) => { const c = new Float32Array(stride); c.set(x.subarray(job.pos, job.pos + stride)); return c; };
  const { mixL, mixR, vocL, vocR } = await job.sep.step(take(job.l), take(job.r));
  // this stride's output is the song from pos − overlap
  for (let i = 0; i < stride; i++) {
    const at = job.pos - overlap + i;
    if (at < 0 || at >= job.out.left.length) continue;
    job.out.vocL[at] = vocL[i];
    job.out.vocR[at] = vocR[i];
    job.out.left[at] = mixL[i] - vocL[i];
    job.out.right[at] = mixR[i] - vocR[i];
  }
  job.pos += stride;
  if (job.pos - overlap >= job.out.left.length) {
    preJobs.shift();
    preCache.delete(job.id);
    preCache.set(job.id, job.out);
    while (preCache.size > PRE_KEEP) preCache.delete(preCache.keys().next().value);
  }
}

function onPre(msg) {
  if (!engine?.preSeparator || typeof msg.id !== 'string') return;
  if (preCache.has(msg.id) || preJobs.some((j) => j.id === msg.id)) return;
  const l = resample(msg.left, msg.rate, sampleRate), r = resample(msg.right, msg.rate, sampleRate);
  const n = l.length;
  preJobs.push({ id: msg.id, sep: engine.preSeparator(), l, r, pos: 0,
    out: { left: new Float32Array(n), right: new Float32Array(n), vocL: new Float32Array(n), vocR: new Float32Array(n), strength: 1 } });
  while (preJobs.length > PRE_KEEP) preJobs.shift();
}

/**
 * What the lyrics timing hears of a chunk: its singing ('speech', if enough) and loudness ('envelope').
 * `when` places it: a live chunk's contextTime (and the engine's delay), or a song start separated
 * ahead's contentT0 (s into the song) and songId.
 */
function postAnalysis(out, when) {
  if (out.speech) {
    self.postMessage({
      type: 'speech', audio: out.speech, rate: out.speechRate, span: out.speechSpan, voicedSec: out.speechVoicedSec,
      durationSec: out.speech.length / out.speechRate, ...when,
    }, [out.speech.buffer]);
  }
  if (out.envelope) {
    self.postMessage({
      type: 'envelope', frameSec: out.envelope.frameSec, values: Array.from(out.envelope.values),
      // a duet's two singers: pitch (Hz), cleanness and tone colour (12 per frame), rounded
      pitch: out.envelope.voice ? Array.from(out.envelope.voice.pitch, (v) => Math.round(v)) : null,
      dip: out.envelope.voice ? Array.from(out.envelope.voice.dip, (v) => Math.round(v * 1000) / 1000) : null,
      tone: out.envelope.voice ? Array.from(out.envelope.voice.tone, (v) => Math.round(v * 100) / 100) : null,
      // and the overtones (two voices an octave apart)
      lift: out.envelope.voice?.lift ? Array.from(out.envelope.voice.lift, (v) => Math.round(v * 100) / 100) : null,
      shr: out.envelope.voice?.shr ? Array.from(out.envelope.voice.shr, (v) => Math.round(v * 100) / 100) : null,
      ...when,
    });
  }
}

/**
 * The lyrics timing for a song start separated ahead: the part its output starts with (the
 * look-ahead, until its hidden copy's live chunks take over) heard as live chunks would be. Else
 * the AI never hears the song's first lines (APT., skipped to: the first lines weren't timed, and
 * the lyrics waited 13 s), as that part never passes through the live path.
 */
function analyzePre(pre, id, samples) {
  if (!engine?.analyze) return;
  const step = engine.chunkSize;
  const end = Math.min(samples, pre.vocL.length);
  for (let at = 0; at < end; at += step) {
    const to = Math.min(at + step, end); // the live chunks carry on from there
    postAnalysis(engine.analyze(pre.vocL.subarray(at, to), pre.vocR.subarray(at, to)), { contentT0: at / sampleRate, songId: id });
  }
}

function onPrefill(msg) {
  const pre = preCache.get(msg.id);
  const D = engine ? engine.latencySamples + (engine.outputDelaySamples || 0) : 0;
  const fadeAt = D + Math.round(PRE_FADE_AT_SEC * sampleRate), fadeLen = Math.round(PRE_FADE_SEC * sampleRate);
  if (!pre || !port || pre.left.length < fadeAt + fadeLen) {
    self.postMessage({ type: 'prefilled', reqId: msg.reqId, ok: false });
    return;
  }
  // after any chunk being processed: its output belongs to the song being left
  queue = queue.then(() => {
    prefillWaits.set(msg.reqId, D / sampleRate);
    const copy = { left: pre.left.slice(), right: pre.right.slice(), vocL: pre.vocL.slice(), vocR: pre.vocR.slice(), strength: pre.strength };
    port.postMessage({ type: 'prefill', reqId: msg.reqId, ...copy, fadeAt, fadeLen }, [copy.left.buffer, copy.right.buffer, copy.vocL.buffer, copy.vocR.buffer]);
    analyzePre(pre, msg.id, D);
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    sampleRate = msg.sampleRate;
    try {
      const mod = await import(new URL(msg.module, new URL('./engines/', import.meta.url)));
      engine = await mod.createEngine({
        ...msg.options,
        sampleRate,
        onProgress: (p) => self.postMessage({ type: 'progress', phase: p.phase, fraction: p.fraction }),
      });
      self.postMessage({
        type: 'ready', latencySamples: engine.latencySamples,
        outputDelaySamples: engine.outputDelaySamples || 0, warmupSeconds: engine.warmupSeconds ?? null,
        chunkSize: engine.chunkSize,
      });
    } catch (err) {
      self.postMessage({ type: 'failed', reason: String(err && err.message || err), probe: await probeGpu() });
    }
  } else if (msg.type === 'connect') {
    connect(e.ports[0]);
  } else if (msg.type === 'pre') {
    onPre(msg);
  } else if (msg.type === 'pre-status') {
    self.postMessage({ type: 'pre-status', reqId: msg.reqId, ready: preCache.has(msg.id) });
  } else if (msg.type === 'prefill') {
    onPrefill(msg);
  }
};

function connect(p) {
  if (!engine) { p.close(); return; }
  port = p; // the worklet a prefill goes to (the latest one)
  // a new worklet (engine swap): start clean
  queue = queue.then(() => { engine.reset?.(); lastGeneration = null; });
  p.onmessage = (ev) => {
    const chunk = ev.data;
    if (chunk.type === 'prefilled') {
      if (prefillWaits.has(chunk.reqId)) {
        self.postMessage({ type: 'prefilled', reqId: chunk.reqId, ok: true, startSec: prefillWaits.get(chunk.reqId) });
        prefillWaits.delete(chunk.reqId);
      }
      return;
    }
    if (chunk.type !== 'chunk') return;
    queue = queue.then(async () => {
      if (chunk.generation !== lastGeneration) {
        // first chunk after a flush: start from a clean state
        if (lastGeneration !== null) engine.reset?.();
        lastGeneration = chunk.generation;
      }
      const out = await engine.processChunk({ left: chunk.left, right: chunk.right }, chunk.params);
      const msg = { type: 'out', left: out.left, right: out.right, generation: chunk.generation };
      const transfer = [out.left.buffer, out.right.buffer];
      if (out.vocals) {
        // separated vocals ride along, so the voice level can be changed as the audio plays
        Object.assign(msg, { vocL: out.vocals.left, vocR: out.vocals.right, strength: out.vocals.strength });
        transfer.push(out.vocals.left.buffer, out.vocals.right.buffer);
      }
      p.postMessage(msg, transfer);
      postAnalysis(out, {
        contextTime: chunk.contextTime, inputStart: chunk.inputStart,
        outputDelaySamples: engine.outputDelaySamples || 0, sampleRate,
      });
    }).catch((err) => {
      console.error('engine chunk failed', err);
      self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
    });
    if (preJobs.length) {
      queue = queue.then(preStep).catch((err) => {
        console.warn('karaoke: separating a queued song ahead failed', err);
        preJobs.shift();
      });
    }
  };
  p.postMessage({
    type: 'config', chunkSize: engine.chunkSize, latencySamples: engine.latencySamples,
    outputDelaySamples: engine.outputDelaySamples || 0,
  });
}

/** Diagnostic: is WebGPU visible here, and does it give us an adapter? */
async function probeGpu() {
  if (!('gpu' in navigator)) return 'worker: no navigator.gpu';
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return `worker: adapter ${adapter ? 'ok' : 'null'}`;
  } catch (e) {
    return `worker: requestAdapter threw ${e && e.message}`;
  }
}
