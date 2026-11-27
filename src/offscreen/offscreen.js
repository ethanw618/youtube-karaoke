// Offscreen document: owns the Web Audio graph.
//   tab audio ─┬→ engine-host worklet → engineGain → speakers   (vocals removed; AI adds a fixed delay)
//              └→ directGain → speakers                         (zero delay: ads, non-watch pages)
//   mic → micGain (mono, boosted) → softClip → speakers (dry) and → reverb → wetGain → speakers
//
// The AI engine loads in a Worker in the background (model download + warm-up) while Classic
// plays; the content script swaps to it (OFFSCREEN_CONTROL engine 'ai') once it reports ready.

import * as M from '../shared/messages.js';
import { ENGINES } from '../audio/engines/registry.js';
import { makeImpulse } from '../audio/reverb.js';
import { micAudioConstraints, micChoices, micLevel, pickMicDevice, softClipCurve } from '../audio/mic.js';
import { underrunWatch } from '../audio/underrun-watch.js';
import { failReason } from '../audio/ai/fail-reason.js';
import { decodePcm16 } from '../shared/pcm.js';
import { PartyHost } from './party-host.js';

let session = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === M.OFFSCREEN_PARTY) {
    sendResponse(onParty(msg));
    return;
  }
  if (msg.type === M.OFFSCREEN_PRE) {
    if (!session) { sendResponse(null); return; }
    onPre(session, msg).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (msg.type === M.OFFSCREEN_START) start(msg).catch(fail);
  else if (msg.type === M.OFFSCREEN_STOP) stop();
  else if (!session) return;
  else if (msg.type === M.OFFSCREEN_PARAMS) {
    const micBefore = session.params.micDevice;
    session.params = { ...session.params, ...msg.params };
    applyParams();
    // another mic picked: reopen on it (the default if it isn't connected)
    if ((session.params.micDevice || '') !== (micBefore || '')) {
      const s = session;
      startMic(s).then(() => { if (session === s) { applyParams(); sendStatus(); } });
    }
  } else if (msg.type === M.OFFSCREEN_PASSTHROUGH) {
    // non-watch page in the karaoke tab: unprocessed, zero-delay audio and no mic
    session.passthrough = msg.on;
    applyParams();
  } else if (msg.type === M.OFFSCREEN_CONTROL) {
    control(msg.op, msg.value);
  } else if (msg.type === M.MIC_RETRY && !session.mic.stream) {
    session.status.micError = null;
    startMic(session).then(() => { applyParams(); sendStatus(); });
  }
});

async function start({ streamId, engineId, params }) {
  stop();
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const s = {
    ctx, params: { ...M.DEFAULT_PARAMS, ...params }, passthrough: false, route: 'engine',
    streams: [], source: null, host: null, engineId: null, hostWorker: null,
    engineGain: null, directGain: null, micGain: null, wetGain: null,
    ai: { worker: null, state: null, info: null, progress: null, failReason: null },
    asr: { worker: null, state: null, progress: null, failReason: null, language: 'english', busy: null, queued: null, fifo: [], forLyrics: false,
      nextId: 1, wanted: false, pausedUntil: 0, errors: 0, timer: 0 },
    // lyrics timing (experimental): letter probabilities of the separated vocals, for the tab
    al: { worker: null, state: null, progress: null, failReason: null, wanted: false, busy: null, queue: [],
      nextId: 1, errors: 0, timer: 0 },
    // a duet's voice prints (audio/voice-worker.js), for the tab to tell who sings each line
    pr: { worker: null, state: null, wanted: false },
    // the open mic: its stream and source (swapped when another is picked), the input in use
    // ('' = the default) and the inputs to pick from
    mic: { seq: 0, pending: 0, stream: null, source: null, id: '', defaultLabel: '', devices: [] },
    watch: underrunWatch({ limit: 3, windowSec: 20 }),
    status: { latencySamples: 0, mono: false, micError: null, error: null, underruns: 0 },
  };
  session = s;

  await ctx.audioWorklet.addModule(new URL('../audio/host-worklet.js', import.meta.url));
  const tabStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  if (session !== s) { tabStream.getTracks().forEach(t => t.stop()); return; }
  s.streams.push(tabStream);

  s.source = ctx.createMediaStreamSource(tabStream);
  s.engineGain = ctx.createGain();
  s.directGain = ctx.createGain();
  s.engineGain.connect(ctx.destination);
  s.directGain.connect(ctx.destination);
  s.source.connect(s.directGain);

  // A dev override (storage.local devEngine) can pick any registered engine; otherwise start on
  // Classic and load the AI in the background if it's wanted.
  const first = engineId && engineId !== 'ai' && engineId !== 'classic' && ENGINES[engineId] ? engineId : 'classic';
  attachHost(first);
  if (s.params.engine === 'ai' || engineId === 'ai') preloadAi(s);

  await startMic(s);
  applyParams();
  await ctx.resume();
  sendStatus();
}

/** Builds an engine-host node for `engineId` on the existing source and swaps it in. */
function attachHost(engineId) {
  const s = session;
  const engine = ENGINES[engineId];
  const host = new AudioWorkletNode(s.ctx, 'engine-host', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    channelCount: 2, channelCountMode: 'explicit',
    processorOptions: { engineId, kind: engine.kind },
  });
  host.port.onmessage = (e) => onHostMessage(s, host, e.data);

  let worker = null;
  if (engine.kind === 'buffered') {
    if (engineId === 'ai') {
      worker = s.ai.worker;
    } else {
      worker = new Worker(new URL('../audio/engine-worker.js', import.meta.url), { type: 'module' });
      worker.postMessage({ type: 'init', module: engine.module, sampleRate: s.ctx.sampleRate });
    }
    const ch = new MessageChannel();
    worker.postMessage({ type: 'connect' }, [ch.port1]);
    host.port.postMessage({ type: 'connect' }, [ch.port2]);
  }

  const old = s.host;
  const oldWorker = s.hostWorker;
  s.host = host;
  s.engineId = engineId;
  s.hostWorker = engineId === 'ai' ? null : worker; // the AI worker is kept for re-swaps
  s.status.latencySamples = 0;
  s.source.connect(host);
  host.connect(s.engineGain);
  if (old) {
    try { s.source.disconnect(old); } catch {}
    old.disconnect();
    old.port.postMessage({ type: 'dispose' });
    old.port.close();
  }
  s.watch = underrunWatch({ limit: 3, windowSec: 20 });
  if (oldWorker) oldWorker.terminate();
  applyParams();
  sendStatus();
}

function onHostMessage(s, host, msg) {
  if (session !== s || s.host !== host) return;
  if (msg.type === 'latency') s.status.latencySamples = msg.latencySamples;
  else if (msg.type === 'mono') s.status.mono = msg.value;
  else if (msg.type === 'underrun') {
    s.status.underruns = msg.count;
    // the vocal remover fell behind: give it the GPU to itself for a while
    s.asr.pausedUntil = performance.now() + ASR_PAUSE_MS;
    s.asr.queued = null;
    s.asr.fifo = [];
    s.al.queue = [];
    if (s.engineId === 'ai' && s.watch.report(s.ctx.currentTime)) {
      failAi(s, 'too slow');
      return;
    }
  }
  sendStatus();
}

// s of extra look-ahead for AI lyrics timing. Vocals reach the timing model in ~6 s blocks; without
// it a block arrives about as playback reaches it, so most lines were timed while being sung.
// Measured on the Gee MV (dev/mv-sync-eval, evalApi.shown): lines with syllable timing when their
// sweep begins, 8/54 → 48/54. Costs the same extra wait after loading or seeking.
const AI_TIMING_LOOKAHEAD_SEC = 6;

function preloadAi(s) {
  if (s.ai.worker) return;
  const engine = ENGINES.ai;
  const worker = new Worker(new URL('../audio/engine-worker.js', import.meta.url), { type: 'module' });
  s.ai = { worker, state: 'loading', info: null, progress: { phase: 'download', fraction: 0 }, failReason: null };
  let lastPct = -1;
  worker.onmessage = (e) => {
    if (session !== s || s.ai.worker !== worker) return;
    const msg = e.data;
    if (msg.type === 'progress') {
      s.ai.progress = { phase: msg.phase, fraction: msg.fraction };
      const pct = Math.floor(msg.fraction * 100);
      if (pct !== lastPct) { lastPct = pct; sendStatus(); }
    } else if (msg.type === 'ready') {
      s.ai.state = 'ready';
      s.ai.progress = null;
      s.ai.info = msg;
      if (s.asr.wanted) startTranscriber(s); // after the separation model, so the two don't compete while loading
      if (s.al.wanted) startAligner(s);
      if (s.pr.wanted) startPrints(s);
      sendStatus();
    } else if (msg.type === 'pre-status' || msg.type === 'prefilled') {
      s.ai.asks?.get(msg.reqId)?.(msg);
      s.ai.asks?.delete(msg.reqId);
    } else if (msg.type === 'failed') {
      failAi(s, msg.reason, msg.probe);
    } else if (msg.type === 'envelope') {
      sendEnvelope(s, msg);
    } else if (msg.type === 'speech' && msg.contentT0 != null) {
      // a song start separated ahead: for the lyrics timing only (its time in the song goes along)
      if (s.al.wanted) queueAlign(s, msg);
    } else if (msg.type === 'speech') {
      // the transcriber needs more singing than lyrics timing does (see engines/ai.js)
      const forAsr = (msg.voicedSec ?? Infinity) >= ASR_MIN_VOICED_SEC;
      if (s.pr.state === 'ready') {
        const audio = msg.audio.slice();
        s.pr.worker.postMessage({ type: 'audio', audio, rate: msg.rate, epochMs: chunkEpochMs(s, msg) }, [audio.buffer]);
      }
      if (s.al.wanted) queueAlign(s, forAsr ? { ...msg, audio: msg.audio.slice() } : msg);
      if (forAsr) queueSpeech(s, msg);
    }
  };
  worker.onerror = (e) => failAi(s, e.message || 'worker error');
  // with AI lyrics timing on, the vocals reach the timing model this much earlier
  const extraLatencySec = s.params.aiTiming ? AI_TIMING_LOOKAHEAD_SEC : 0;
  worker.postMessage({ type: 'init', module: engine.module, sampleRate: s.ctx.sampleRate, options: { extraLatencySec } });
  sendStatus();
}

async function failAi(s, reason, workerProbe = '') {
  if (s.ai.state === 'failed') return;
  s.ai.state = 'failed'; // set before awaiting, so a second failure can't run this twice
  const pageProbe = await probePageGpu();
  s.ai.failDetail = [String(reason || ''), workerProbe, pageProbe].filter(Boolean).join(' | ');
  console.warn('karaoke: AI engine unavailable:', s.ai.failDetail);
  s.ai.state = 'failed';
  s.ai.failReason = failReason(reason);
  s.ai.progress = null;
  if (s.engineId === 'ai') attachHost('classic');
  s.ai.worker?.terminate();
  s.ai.worker = null;
  // no separation means no vocals to transcribe: free the GPU
  clearTimeout(s.asr.timer);
  s.asr.worker?.terminate();
  s.asr.worker = null;
  s.asr.state = null;
  s.asr.busy = s.asr.queued = null;
  s.asr.fifo = [];
  stopAligner(s, null);
  stopPrints(s);
  sendStatus();
}

/** Diagnostic: WebGPU in this (offscreen) document. */
async function probePageGpu() {
  if (!('gpu' in navigator)) return 'page: no navigator.gpu';
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return `page: adapter ${adapter ? 'ok' : 'null'}`;
  } catch (e) {
    return `page: requestAdapter threw ${e && e.message}`;
  }
}

// ---------- the phone queue, hosted here through the relay (party-host.js) ----------

let partyHost = null; // lives with this document, i.e. while the karaoke is on

function onParty(msg) {
  if (msg.op === 'start') {
    const same = partyHost && partyHost.joinUrl.startsWith(`${msg.relayUrl.replace(/\/+$/, '')}/r/${msg.room}#`);
    if (!same) {
      partyHost?.stop();
      partyHost = new PartyHost({ relayUrl: msg.relayUrl, room: msg.room, token: msg.token, secret: msg.secret });
    }
    return true;
  }
  if (msg.op === 'stop') {
    partyHost?.stop();
    partyHost = null;
    return true;
  }
  if (msg.op === 'sync') return partyHost ? partyHost.sync(msg.body) : null;
  return null;
}

// ---------- a queued song's start, separated ahead (engine-worker.js 'pre') ----------

const PRE_ASK_MS = 3000;

/** Asks the AI worker; resolves with its answer, or null. */
function askAi(s, msg) {
  const w = s.ai.worker;
  if (!w || s.ai.state !== 'ready') return Promise.resolve(null);
  s.ai.asks ??= new Map();
  s.ai.nextAsk = (s.ai.nextAsk || 0) + 1;
  const reqId = s.ai.nextAsk;
  return new Promise((resolve) => {
    const t = setTimeout(() => { s.ai.asks.delete(reqId); resolve(null); }, PRE_ASK_MS);
    s.ai.asks.set(reqId, (m) => { clearTimeout(t); resolve(m); });
    w.postMessage({ ...msg, reqId });
  });
}

async function onPre(s, msg) {
  if (msg.op === 'audio') {
    // the parts of one song's start; to the AI worker once all are here
    s.preParts ??= new Map();
    const got = s.preParts.get(msg.id) || { count: msg.count, rate: msg.rate, l: [], r: [] };
    got.l[msg.seq] = decodePcm16(msg.l);
    got.r[msg.seq] = decodePcm16(msg.r);
    s.preParts.set(msg.id, got);
    if (got.l.filter(Boolean).length < got.count) return true;
    s.preParts.delete(msg.id);
    const join = (parts) => {
      const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return out;
    };
    const left = join(got.l), right = join(got.r);
    if (s.ai.state !== 'ready' || !s.ai.worker) return false;
    s.ai.worker.postMessage({ type: 'pre', id: msg.id, left, right, rate: got.rate }, [left.buffer, right.buffer]);
    return true;
  }
  if (msg.op === 'status') return !!(await askAi(s, { type: 'pre-status', id: msg.id }))?.ready;
  if (msg.op === 'prefill') {
    if (s.engineId !== 'ai') return { ok: false };
    const r = await askAi(s, { type: 'prefill', id: msg.id });
    return r?.ok ? { ok: true, startSec: r.startSec } : { ok: false };
  }
  return null;
}

function control(op, value) {
  const s = session;
  if (op === 'engine') {
    if (value === 'ai') {
      if (s.ai.state === 'ready' && s.engineId !== 'ai') attachHost('ai');
      else if (!s.ai.worker && s.ai.state !== 'ready') preloadAi(s);
    } else if (s.engineId !== 'classic') {
      attachHost('classic');
    }
  } else if (op === 'route') {
    s.route = value === 'direct' ? 'direct' : 'engine';
    applyParams();
  } else if (op === 'hold') {
    s.host?.port.postMessage({ type: 'hold', on: !!value });
  } else if (op === 'flush') {
    s.host?.port.postMessage({ type: 'flush' });
    s.asr.queued = null; // audio from before a seek no longer matters
    s.asr.fifo = [];
    s.al.queue = [];
  } else if (op === 'language') {
    s.asr.language = value || null; // null: detected from the singing (no lyrics' language to go by)
    if (!s.asr.language) s.asr.song = (s.asr.song ?? 0) + 1; // a new song: its language detected anew
  } else if (op === 'asrlyrics') {
    s.asr.forLyrics = !!value; // transcripts are the lyrics: keep every chunk
    if (!s.asr.forLyrics) s.asr.fifo = [];
  } else if (op === 'aitiming') {
    s.al.wanted = !!value; // lyrics loaded and AI timing on
    if (s.al.wanted && s.ai.state === 'ready') startAligner(s);
    if (!s.al.wanted) s.al.queue = [];
  } else if (op === 'voices') {
    s.pr.wanted = !!value; // a duet whose lyrics don't say who sings
    if (s.pr.wanted && s.ai.state === 'ready' && !s.pr.worker && s.pr.state !== 'failed') startPrints(s);
    if (!s.pr.wanted && s.pr.worker) { stopPrints(s); sendStatus(); }
  } else if (op === 'transcribe') {
    s.asr.wanted = !!value; // lyrics loaded and auto-sync on (and AI timing off)
    if (s.asr.wanted && s.ai.state === 'ready') startTranscriber(s);
    if (!s.asr.wanted) { s.asr.queued = null; s.asr.fifo = []; }
  }
}

/** Maps the chunk's capture time (AudioContext clock) to wall-clock ms and forwards the envelope. */
/** Wall-clock ms at which the first sample of an engine output chunk was captured. */
function chunkEpochMs(s, msg) {
  const ts = s.ctx.getOutputTimestamp();
  const epochAtChunk = performance.timeOrigin + ts.performanceTime + (msg.contextTime - ts.contextTime) * 1000;
  return epochAtChunk - (msg.outputDelaySamples / msg.sampleRate) * 1000;
}

function sendEnvelope(s, msg) {
  // a song start separated ahead is placed by its time in the song (and which song), not a clock
  const when = msg.contentT0 != null ? { contentT0: msg.contentT0, songId: msg.songId } : { epochMs: chunkEpochMs(s, msg) };
  chrome.runtime.sendMessage({ type: M.VOCAL_ACTIVITY, ...when, frameSec: msg.frameSec, values: msg.values, pitch: msg.pitch, dip: msg.dip, tone: msg.tone, lift: msg.lift, shr: msg.shr })
    .catch(() => {});
}

// ---- transcription (Whisper in its own Worker) ----

function startTranscriber(s) {
  if (s.asr.worker || s.asr.state === 'failed') return;
  const info = s.ai.info;
  if (info?.warmupSeconds && info.chunkSize && info.warmupSeconds > ASR_MAX_LOAD * (info.chunkSize / s.ctx.sampleRate)) {
    // separation alone already uses most of the GPU time: transcription would cause gaps
    s.asr.state = 'failed';
    s.asr.failReason = 'this Mac is busy with the vocal remover';
    sendStatus();
    return;
  }
  const worker = new Worker(new URL('../audio/transcriber-worker.js', import.meta.url), { type: 'module' });
  s.asr.worker = worker;
  s.asr.state = 'loading';
  s.asr.progress = 0;
  worker.onmessage = (e) => {
    if (session !== s || s.asr.worker !== worker) return;
    const msg = e.data;
    if (msg.type === 'progress') { s.asr.progress = msg.fraction; sendStatus(); }
    else if (msg.type === 'ready') { s.asr.state = 'ready'; s.asr.progress = null; sendStatus(); pumpSpeech(s); }
    else if (msg.type === 'failed') { failTranscriber(s, msg.reason); }
    else if (msg.type === 'text') {
      const job = s.asr.busy;
      if (!job || job.id !== msg.id) return; // timed out earlier
      clearTimeout(s.asr.timer);
      s.asr.busy = null;
      if (msg.error) noteAsrError(s, msg.error);
      else {
        s.asr.errors = 0;
        if (msg.text.trim()) {
          chrome.runtime.sendMessage({
            type: M.TRANSCRIPT, epochMs: job.epochMs, durationSec: job.durationSec,
            spanFrom: job.span?.from ?? 0, spanTo: job.span?.to ?? job.durationSec, text: msg.text,
          }).catch(() => {});
        }
      }
      pumpSpeech(s);
    }
  };
  worker.onerror = (e) => failTranscriber(s, e.message || 'worker error');
  worker.postMessage({ type: 'init' });
  sendStatus();
}

/** Errors or hangs in a row mean the transcriber is broken: stop it, keep loudness-only sync. */
function noteAsrError(s, reason) {
  s.asr.errors++;
  if (s.asr.errors >= ASR_MAX_ERRORS) failTranscriber(s, reason);
}

function failTranscriber(s, reason) {
  console.warn('karaoke: transcription unavailable:', reason);
  s.asr.state = 'failed';
  s.asr.failReason = failReason(reason);
  s.asr.worker?.terminate();
  s.asr.worker = null;
  clearTimeout(s.asr.timer);
  s.asr.busy = s.asr.queued = null;
  s.asr.fifo = [];
  sendStatus();
}

/** At most one transcription in flight plus one waiting; a newer chunk replaces the waiting one. */
function queueSpeech(s, msg) {
  if (s.asr.state === 'failed' || !s.asr.wanted || performance.now() < s.asr.pausedUntil) return;
  const job = {
    id: s.asr.nextId++, audio: msg.audio, rate: msg.rate, span: msg.span, durationSec: msg.durationSec,
    epochMs: chunkEpochMs(s, msg),
  };
  if (s.asr.forLyrics) {
    // transcripts are the lyrics: every chunk is a line, so they wait in order (a few at most)
    s.asr.fifo.push(job);
    while (s.asr.fifo.length > ASR_LYRICS_QUEUE) s.asr.fifo.shift();
  } else s.asr.queued = job;
  pumpSpeech(s);
}

function pumpSpeech(s) {
  if (s.asr.state !== 'ready' || s.asr.busy) return;
  const job = s.asr.forLyrics ? s.asr.fifo.shift() : s.asr.queued;
  if (!job) return;
  if (!s.asr.forLyrics) s.asr.queued = null;
  s.asr.busy = job;
  s.asr.worker.postMessage({ type: 'transcribe', id: job.id, audio: job.audio, rate: job.rate, language: s.asr.language, song: s.asr.song ?? 0 },
    [job.audio.buffer]);
  clearTimeout(s.asr.timer);
  s.asr.timer = setTimeout(() => {
    if (s.asr.busy !== job) return;
    s.asr.busy = null;
    noteAsrError(s, 'stopped responding');
    pumpSpeech(s);
  }, ASR_TIMEOUT_MS);
}

/**
 * Opens the chosen mic (params.micDevice, or the default if it's gone) and swaps it in live: the
 * gain, clipper and reverb stay, only the source changes. Called again when the choice changes,
 * a device is plugged in or out, or the open mic stops (unplugged).
 */
async function startMic(s) {
  s.mic.pending++;
  try { await openMic(s); } finally { s.mic.pending--; }
}

async function openMic(s) {
  const seq = ++s.mic.seq; // a newer open wins
  let devices = await listInputs();
  const want = pickMicDevice(s.params.micDevice, devices);
  let stream = null, id = want, error = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints(want) });
  } catch (err) {
    error = err;
    if (want && err?.name !== 'NotAllowedError' && err?.name !== 'SecurityError') {
      // the chosen mic went away (or is busy) between listing and opening: the default instead
      id = '';
      stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints('') })
        .catch((e) => { error = e; return null; });
    }
  }
  const stale = () => session !== s || seq !== s.mic.seq;
  if (stale()) { stream?.getTracks().forEach(t => t.stop()); return; }
  // names show once the mic is allowed: list again now that it's open
  if (stream) devices = await listInputs();
  if (stale()) { stream?.getTracks().forEach(t => t.stop()); return; }
  s.mic.devices = devices;
  if (!stream) {
    if (s.micTrack?.readyState === 'live') return; // keep the mic that works
    closeMic(s);
    s.status.micError = error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'denied' : 'unavailable';
    return;
  }

  const { ctx } = s;
  if (!s.micGain) {
    // Mixed to mono: a 2-input interface with the mic on input 1 would otherwise sing in one ear.
    s.micGain = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    const clip = new WaveShaperNode(ctx, { curve: softClipCurve(), oversample: 'none' });
    s.wetGain = ctx.createGain();
    const reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(ctx);
    s.micGain.connect(clip);
    clip.connect(ctx.destination);
    clip.connect(reverb).connect(s.wetGain).connect(ctx.destination);
  }
  closeMic(s);
  s.status.micError = null;
  s.mic.stream = stream;
  s.mic.id = id;
  s.mic.defaultLabel = defaultLabel(devices);
  s.micTrack = stream.getAudioTracks()[0];
  s.mic.source = ctx.createMediaStreamSource(stream);
  s.mic.source.connect(s.micGain);
  // unplugged: open whatever is the right mic now
  s.micTrack?.addEventListener('ended', () => {
    if (session === s && s.mic.stream === stream) startMic(s).then(() => { applyParams(); sendStatus(); });
  });
}

function closeMic(s) {
  s.mic.source?.disconnect();
  s.mic.stream?.getTracks().forEach(t => t.stop());
  s.mic.source = s.mic.stream = s.micTrack = null;
}

const defaultLabel = (devices) => devices.find((d) => d.kind === 'audioinput' && d.deviceId === 'default')?.label ?? '';

async function listInputs() {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).map(({ kind, deviceId, label }) => ({ kind, deviceId, label }));
  } catch {
    return [];
  }
}

/** A device plugged in or out: list it, and move to the chosen mic if it's back (or off one that's gone). */
async function onDeviceChange() {
  const s = session;
  if (!s) return;
  const devices = await listInputs();
  if (session !== s) return;
  s.mic.devices = devices;
  const want = pickMicDevice(s.params.micDevice, devices);
  // on the default, a new system default (a USB mic plugged in, say) is followed too
  const same = want === s.mic.id && (want !== '' || defaultLabel(devices) === s.mic.defaultLabel);
  if (s.micTrack?.readyState === 'live' && same) { sendStatus(); return; }
  await startMic(s);
  applyParams();
  sendStatus();
}
navigator.mediaDevices?.addEventListener('devicechange', onDeviceChange);

function applyParams() {
  const s = session;
  if (!s || !s.host) return;
  s.host.port.postMessage({ type: 'params', params: { strength: s.params.strength } });
  const direct = s.passthrough || s.route === 'direct';
  s.engineGain.gain.value = direct ? 0 : 1;
  s.directGain.gain.value = direct ? 1 : 0;
  if (s.micGain) s.micGain.gain.value = micLevel(s.params, s.passthrough);
  if (s.wetGain) s.wetGain.gain.value = s.params.reverb;
}

/** Mic → speakers delay as Chrome reports it: input latency + our output buffering + device output. */
function micLatencyMs(s) {
  if (!s.micTrack) return null;
  const input = s.micTrack.getSettings().latency ?? 0;
  return Math.round((input + ctxLatency(s.ctx)) * 1000);
}

/** Audio-context delay between our output and the speakers. */
const ASR_PAUSE_MS = 20000; // no transcription for this long after an audio gap
const ASR_MAX_LOAD = 0.6; // skip transcription if separation already takes this share of each chunk
const ASR_TIMEOUT_MS = 15000, ASR_MAX_ERRORS = 3;
const ASR_LYRICS_QUEUE = 3; // chunks waiting for transcription when transcripts are the lyrics
const ASR_MIN_VOICED_SEC = 1.5; // only chunks with real singing are transcribed
const AL_QUEUE = 3, AL_TIMEOUT_MS = 10000, AL_MAX_ERRORS = 3;

// ---- lyrics timing (MMS aligner's acoustic model in its own Worker, experimental) ----

function startAligner(s) {
  if (s.al.worker || s.al.state === 'failed') return;
  const worker = new Worker(new URL('../audio/aligner-worker.js', import.meta.url), { type: 'module' });
  s.al.worker = worker;
  s.al.state = 'loading';
  s.al.progress = 0;
  let lastPct = -1;
  worker.onmessage = (e) => {
    if (session !== s || s.al.worker !== worker) return;
    const msg = e.data;
    if (msg.type === 'progress') {
      s.al.progress = msg.fraction;
      const pct = Math.floor(msg.fraction * 100);
      if (pct !== lastPct) { lastPct = pct; sendStatus(); }
    } else if (msg.type === 'ready') { s.al.state = 'ready'; s.al.progress = null; sendStatus(); pumpAlign(s); }
    else if (msg.type === 'failed') stopAligner(s, msg.reason);
    else if (msg.type === 'emissions') {
      if (!s.al.busy || s.al.busy.id !== msg.id) return; // timed out earlier
      clearTimeout(s.al.timer);
      const job = s.al.busy;
      s.al.busy = null;
      if (msg.error) {
        if (++s.al.errors >= AL_MAX_ERRORS) { stopAligner(s, msg.error); return; }
      } else {
        s.al.errors = 0;
        const when = job.contentT0 != null ? { contentT0: job.contentT0, songId: job.songId } : { epochMs: msg.epochMs };
        chrome.runtime.sendMessage({
          type: M.EMISSIONS, ...when, frameSec: msg.frameSec, T: msg.T, V: msg.V, data: Array.from(msg.data),
        }).catch(() => {});
      }
      pumpAlign(s);
    }
  };
  worker.onerror = (e) => stopAligner(s, e.message || 'worker error');
  worker.postMessage({ type: 'init' });
  sendStatus();
}

/** reason null: stopped because the AI engine went away; otherwise it failed. */
function stopAligner(s, reason) {
  if (reason) {
    console.warn('karaoke: lyrics timing unavailable:', reason);
    s.al.state = 'failed';
    s.al.failReason = failReason(reason);
  } else if (s.al.state !== 'failed') s.al.state = null;
  clearTimeout(s.al.timer);
  s.al.worker?.terminate();
  s.al.worker = null;
  s.al.busy = null;
  s.al.queue = [];
  sendStatus();
}

// ---- voice prints (a duet's singers, in their own Worker on the CPU) ----

function startPrints(s) {
  const worker = new Worker(new URL('../audio/voice-worker.js', import.meta.url), { type: 'module' });
  s.pr.worker = worker;
  s.pr.state = 'loading';
  worker.onmessage = (e) => {
    if (session !== s || s.pr.worker !== worker) return;
    const msg = e.data;
    if (msg.type === 'ready') { s.pr.state = 'ready'; sendStatus(); }
    else if (msg.type === 'failed') {
      console.warn('karaoke: voice prints unavailable:', msg.reason);
      stopPrints(s);
      s.pr.state = 'failed';
      sendStatus();
    } else if (msg.type === 'prints') {
      chrome.runtime.sendMessage({ type: M.VOICE_PRINTS, epochMs: msg.epochMs, windows: msg.windows }).catch(() => {});
    }
  };
  worker.onerror = (e) => { console.warn('karaoke: voice prints failed:', e.message); stopPrints(s); s.pr.state = 'failed'; sendStatus(); };
  worker.postMessage({ type: 'init' });
  sendStatus();
}

function stopPrints(s) {
  s.pr.worker?.terminate();
  s.pr.worker = null;
  if (s.pr.state !== 'failed') s.pr.state = null;
}

/** Chunks wait in order (dropping one leaves a gap in the timing); the oldest go first when behind. */
function queueAlign(s, msg) {
  if (s.al.state === 'failed' || performance.now() < s.asr.pausedUntil) return;
  const when = msg.contentT0 != null ? { contentT0: msg.contentT0, songId: msg.songId } : { epochMs: chunkEpochMs(s, msg) };
  s.al.queue.push({ id: s.al.nextId++, audio: msg.audio, rate: msg.rate, ...when });
  while (s.al.queue.length > AL_QUEUE) s.al.queue.shift();
  pumpAlign(s);
}

function pumpAlign(s) {
  if (s.al.state !== 'ready' || s.al.busy || !s.al.queue.length) return;
  const job = s.al.queue.shift();
  s.al.busy = job;
  s.al.worker.postMessage({ type: 'emit', id: job.id, audio: job.audio, rate: job.rate, epochMs: job.epochMs }, [job.audio.buffer]);
  clearTimeout(s.al.timer);
  s.al.timer = setTimeout(() => {
    if (s.al.busy !== job) return;
    s.al.busy = null;
    if (++s.al.errors >= AL_MAX_ERRORS) stopAligner(s, 'stopped responding');
    else pumpAlign(s);
  }, AL_TIMEOUT_MS);
}

const ctxLatency = (ctx) => (ctx.baseLatency || 0) + (ctx.outputLatency || 0);

function sendStatus() {
  const s = session;
  if (!s) return;
  const { latencySamples, mono, micError, error, underruns } = s.status;
  chrome.runtime.sendMessage({
    type: M.OFFSCREEN_STATUS,
    latencySeconds: latencySamples / s.ctx.sampleRate + (latencySamples ? ctxLatency(s.ctx) : 0),
    mono, micError, error, underruns,
    engine: s.engineId === 'ai' ? 'ai' : 'classic',
    engineState: s.ai.state,
    progress: s.ai.progress,
    failReason: s.ai.failReason,
    failDetail: s.ai.failDetail || null,
    micLatencyMs: micLatencyMs(s),
    micDevices: micChoices(s.mic.devices), // the panel's mic picker
    micDeviceInUse: s.mic.stream ? s.mic.id : null, // '' default, null none open
    micPending: s.mic.pending > 0, // switching mics
    asrState: s.asr.state,
    asrProgress: s.asr.progress,
    asrFailReason: s.asr.failReason,
    alState: s.al.state,
    alProgress: s.al.progress,
    alFailReason: s.al.failReason,
    prState: s.pr.state, // voice prints (a duet's singers)
    aiLatencySeconds: s.ai.info
      ? (s.ai.info.latencySamples + s.ai.info.outputDelaySamples) / s.ctx.sampleRate + ctxLatency(s.ctx)
      : null,
  }).catch(() => {});
}

function fail(err) {
  console.error('karaoke audio failed to start', err);
  if (!session) return;
  session.status.error = String(err && err.message || err);
  sendStatus();
  stop(); // release the tab capture so the tab isn't left silent
}

function stop() {
  partyHost?.stop();
  partyHost = null;
  const s = session;
  if (!s) return;
  session = null;
  s.streams.forEach(st => st.getTracks().forEach(t => t.stop()));
  closeMic(s);
  s.mic.seq++; // a mic still opening is closed when it arrives
  s.hostWorker?.terminate();
  s.ai.worker?.terminate();
  clearTimeout(s.asr.timer);
  s.asr.worker?.terminate();
  clearTimeout(s.al.timer);
  s.al.worker?.terminate();
  s.pr.worker?.terminate();
  s.ctx.close().catch(() => {});
}
