// Plumbing between the audio thread and a buffered (asynchronous) engine.
// Input is collected into fixed-size chunks; processed chunks come back later and are played
// with a fixed delay of `latencySamples`, so output sample j is processed input sample j - latency.
// Late chunks produce silence (an underrun) without shifting the timing.
// hold: input is ignored and output is silent without advancing, so resuming is seamless.
// flush: starts over (a new generation); chunks from before the flush are ignored when they return.
// prefill: a flush whose first output is given (a queued song's start, separated ahead of time):
//   played as is until fadeAt, then crossfaded to the live output, so the new song needn't wait a
//   look-ahead before it's heard.

export class ChunkBridge {
  constructor({ chunkSize, latencySamples }) {
    if (latencySamples < chunkSize) throw new Error('latencySamples must be >= chunkSize');
    this.chunkSize = chunkSize;
    this.latency = latencySamples;
    this.inL = new Float32Array(chunkSize);
    this.inR = new Float32Array(chunkSize);
    this.generation = 0;
    this.held = false;
    this._underruns = 0;
    this.#reset();
  }

  #reset() {
    this.inFill = 0;
    this.nextChunkStart = 0; // input index of the next chunk handed out
    this.outQueue = []; // { start, left, right } in input-index order
    this.receivedStart = 0; // input index of the next chunk expected back
    this.played = 0; // output samples produced so far
    this.wasMissing = false;
    this.pre = null; // { left, right, vocL, vocR, strength, fadeAt, end } (prefill)
  }

  setHold(on) {
    this.held = on;
  }

  /** Drops everything queued or in flight and starts priming again. @returns the new generation */
  flush() {
    this.generation++;
    this.#reset();
    return this.generation;
  }

  /**
   * Starts over with the output's first samples given: out[p] = pre[p] for p < fadeAt, then a
   * crossfade to the live output by fadeAt + fadeLen. The live output there must be the same audio:
   * input from this moment on starts where pre reaches at `latency` + the engine's own delay.
   * @param {{ left: Float32Array, right: Float32Array, vocL?: Float32Array, vocR?: Float32Array, strength?: number }} pre
   * @returns the new generation
   */
  prefill(pre, { fadeAt, fadeLen }) {
    const g = this.flush();
    this.pre = { left: pre.left, right: pre.right, vocL: pre.vocL ?? null, vocR: pre.vocR ?? null,
      strength: pre.strength ?? null, fadeAt, end: fadeAt + Math.max(1, fadeLen) };
    return g;
  }

  get underruns() {
    return this._underruns;
  }

  /**
   * @returns {{ left: Float32Array, right: Float32Array, generation: number, inputStart: number } | null}
   *   a full chunk to process, if one is ready
   */
  pushInput(l, r) {
    if (this.held) return null;
    let ready = null;
    for (let i = 0; i < l.length; i++) {
      this.inL[this.inFill] = l[i];
      this.inR[this.inFill] = r[i];
      if (++this.inFill === this.chunkSize) {
        ready = { left: this.inL.slice(), right: this.inR.slice(), generation: this.generation,
          inputStart: this.nextChunkStart };
        this.nextChunkStart += this.chunkSize;
        this.inFill = 0;
      }
    }
    return ready;
  }

  /** Processed chunks must arrive in the order they were handed out. Stale generations are ignored. */
  receiveOutput(chunk, generation = this.generation) {
    if (generation !== this.generation) return;
    this.outQueue.push({ start: this.receivedStart, left: chunk.left, right: chunk.right,
      vocL: chunk.vocL ?? null, vocR: chunk.vocR ?? null, strength: chunk.strength ?? null });
    this.receivedStart += chunk.left.length;
  }

  /**
   * @param {number|null} [strength] vocal removal now (0–1): chunks that carry their vocals are
   *   re-mixed to it, so the voice level changes at once instead of a look-ahead later
   */
  pullOutput(outL, outR, strength = null) {
    if (this.held) { outL.fill(0); outR.fill(0); return; }
    let missing = false;
    for (let k = 0; k < outL.length; k++) {
      const p = this.played++;
      const want = p - this.latency;
      const pre = this.pre && p < this.pre.end ? this.pre : null;
      if (this.pre && !pre) this.pre = null;
      let v = null;
      if (want >= 0) {
        while (this.outQueue.length && this.outQueue[0].start + this.outQueue[0].left.length <= want) {
          this.outQueue.shift();
        }
        const head = this.outQueue[0];
        if (head && head.start <= want) v = head;
        else if (!pre || p >= pre.fadeAt) missing = true; // the prefill covers it
      }
      let l = 0, r = 0;
      if (v) {
        const j = want - v.start;
        // processed as mix − v.strength·vocals; now mix − strength·vocals
        const g = v.vocL && strength !== null ? v.strength - strength : 0;
        l = g ? v.left[j] + g * v.vocL[j] : v.left[j];
        r = g ? v.right[j] + g * v.vocR[j] : v.right[j];
      }
      if (pre) {
        const has = p < pre.left.length;
        const g = has && pre.vocL && strength !== null ? pre.strength - strength : 0;
        const pl = has ? (g ? pre.left[p] + g * pre.vocL[p] : pre.left[p]) : 0;
        const pr = has ? (g ? pre.right[p] + g * pre.vocR[p] : pre.right[p]) : 0;
        const w = p < pre.fadeAt ? 0 : (p - pre.fadeAt) / (pre.end - pre.fadeAt);
        l = pl * (1 - w) + l * w;
        r = pr * (1 - w) + r * w;
      }
      outL[k] = l;
      outR[k] = r;
    }
    // one underrun per late chunk: count the moment output goes from playing to missing
    if (missing && !this.wasMissing) this._underruns++;
    this.wasMissing = missing;
  }
}
