// Module Worker that loads and runs a buffered engine.
//   main → worker: { type: 'init', module, sampleRate, options? }  loads the engine (may take a while:
//                  model download); options go to the engine's createEngine
//                  { type: 'connect' } + MessagePort      attaches an engine-host worklet
//   worker → main: { type: 'progress', phase, fraction } | { type: 'ready', ... } | { type: 'failed', reason }
//                  { type: 'envelope', frameSec, values, contextTime, inputStart, outputDelaySamples, sampleRate }
//   port ↔ worklet: 'config' / 'chunk' / 'out' (chunks processed strictly in order; 'out' may carry
//                  the separated vocals and the strength used, for re-mixing at play time)

let engine = null;
let sampleRate = 48000;
let queue = Promise.resolve();
let lastGeneration = null;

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
  }
};

function connect(port) {
  if (!engine) { port.close(); return; }
  // a new worklet (engine swap): start clean
  queue = queue.then(() => { engine.reset?.(); lastGeneration = null; });
  port.onmessage = (ev) => {
    const chunk = ev.data;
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
      port.postMessage(msg, transfer);
      if (out.speech) {
        self.postMessage({
          type: 'speech', audio: out.speech, rate: out.speechRate, span: out.speechSpan, voicedSec: out.speechVoicedSec,
          durationSec: out.speech.length / out.speechRate, contextTime: chunk.contextTime,
          outputDelaySamples: engine.outputDelaySamples || 0, sampleRate,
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
          contextTime: chunk.contextTime, inputStart: chunk.inputStart,
          outputDelaySamples: engine.outputDelaySamples || 0, sampleRate,
        });
      }
    }).catch((err) => {
      console.error('engine chunk failed', err);
      self.postMessage({ type: 'failed', reason: String(err && err.message || err) });
    });
  };
  port.postMessage({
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
