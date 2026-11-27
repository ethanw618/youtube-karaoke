// AudioWorkletProcessor "engine-host": runs the selected vocal-removal engine on the tab audio.
// Inline engines run here directly; buffered engines run in engine-worker.js and are bridged with
// ChunkBridge (fixed delay, hold and flush). Also watches for mono audio and reports underruns.

import { createEngine as createClassic } from './engines/classic.js';
import { ChunkBridge } from './chunk-bridge.js';
import { MonoDetector } from './mono.js';

const INLINE_ENGINES = { classic: createClassic };

class EngineHost extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { engineId, kind } = options.processorOptions;
    this.kind = kind;
    this.params = { strength: 1 };
    this.mono = new MonoDetector({ sampleRate });
    this.lastMono = false;
    this.bridge = null;
    this.workerPort = null;
    this.lastUnderruns = 0;
    this.held = false; // remembered so a hold sent before the bridge exists still applies
    this.alive = true;

    if (kind === 'inline') {
      const create = INLINE_ENGINES[engineId] || createClassic;
      this.engine = create({ sampleRate });
      this.port.postMessage({ type: 'latency', latencySamples: this.engine.latencySamples });
    }

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'params') this.params = { ...this.params, ...msg.params };
      else if (msg.type === 'connect') this.#connectWorker(e.ports[0]);
      else if (msg.type === 'hold') { this.held = msg.on; this.bridge?.setHold(msg.on); }
      else if (msg.type === 'dispose') { this.alive = false; this.workerPort?.close(); }
      else if (msg.type === 'flush') {
        this.bridge?.flush();
        this.lastUnderruns = this.bridge ? this.bridge.underruns : 0;
      }
    };
  }

  #connectWorker(port) {
    this.workerPort = port;
    port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'config') {
        this.bridge = new ChunkBridge({ chunkSize: msg.chunkSize, latencySamples: msg.latencySamples });
        this.bridge.setHold(this.held);
        this.port.postMessage({ type: 'latency', latencySamples: msg.latencySamples + (msg.outputDelaySamples || 0) });
      } else if (msg.type === 'out' && this.bridge) {
        this.bridge.receiveOutput(msg, msg.generation); // left/right, and vocals if the engine sends them
      } else if (msg.type === 'prefill' && this.bridge) {
        // skipping to a queued song whose start was separated ahead: held (silent) until its page
        // plays it; then that start plays at once, and the live output carries on from it
        this.held = true;
        this.bridge.setHold(true);
        this.bridge.prefill(msg, { fadeAt: msg.fadeAt, fadeLen: msg.fadeLen });
        this.lastUnderruns = this.bridge.underruns;
        port.postMessage({ type: 'prefilled', reqId: msg.reqId });
      }
    };
  }

  process(inputs, outputs) {
    if (!this.alive) return false; // swapped out: let the node be collected
    const input = inputs[0];
    const [outL, outR] = outputs[0];
    if (!input || input.length === 0) {
      outL.fill(0); outR.fill(0);
      return true;
    }
    const l = input[0];
    const r = input[1] || input[0];

    if (this.kind === 'inline') {
      this.engine.process(l, r, outL, outR, this.params);
    } else if (this.bridge) {
      const chunk = this.bridge.pushInput(l, r);
      if (chunk) {
        // context time at which the chunk's first sample entered (it completed in this block)
        const contextTime = currentTime - (this.bridge.chunkSize - l.length) / sampleRate;
        this.workerPort.postMessage({
          type: 'chunk', left: chunk.left, right: chunk.right, params: this.params,
          generation: chunk.generation, inputStart: chunk.inputStart, contextTime,
        }, [chunk.left.buffer, chunk.right.buffer]);
      }
      this.bridge.pullOutput(outL, outR, this.params.strength);
      if (this.bridge.underruns !== this.lastUnderruns) {
        this.lastUnderruns = this.bridge.underruns;
        this.port.postMessage({ type: 'underrun', count: this.lastUnderruns });
      }
    } else {
      outL.fill(0); outR.fill(0);
    }

    this.mono.update(l, r);
    if (this.mono.isMono !== this.lastMono) {
      this.lastMono = this.mono.isMono;
      this.port.postMessage({ type: 'mono', value: this.lastMono });
    }
    return true;
  }
}

registerProcessor('engine-host', EngineHost);
