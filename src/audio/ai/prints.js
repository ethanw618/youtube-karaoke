// The windows a voice print is taken of (audio/voice-worker.js): WINDOW_SEC long, every STEP_SEC,
// over the separated vocals as their chunks arrive; a window may span two chunks that follow on.

const SR = 16000, WINDOW_SEC = 2, STEP_SEC = 1;
const CONTIGUOUS_MS = 60; // chunks this close follow on

export class PrintStream {
  constructor() { this.buf = null; this.bufMs = 0; this.endMs = -Infinity; }

  /**
   * @param {Float32Array} audio mono, 16 kHz @param {number} epochMs wall-clock ms of its first sample
   * @returns {Array<{ t: number, audio: Float32Array }>} new windows; t: s after epochMs (< 0: it
   *   began in the chunk before)
   */
  push(audio, epochMs) {
    if (this.buf && Math.abs(this.endMs - epochMs) < CONTIGUOUS_MS) {
      const b = new Float32Array(this.buf.length + audio.length);
      b.set(this.buf); b.set(audio, this.buf.length);
      this.buf = b;
    } else {
      this.buf = audio;
      this.bufMs = epochMs;
    }
    this.endMs = epochMs + (audio.length / SR) * 1000;
    const out = [], n = WINDOW_SEC * SR, step = STEP_SEC * SR;
    let s = 0;
    for (; s + n <= this.buf.length; s += step) {
      out.push({ t: Math.round(this.bufMs + (s / SR) * 1000 - epochMs) / 1000, audio: this.buf.slice(s, s + n) });
    }
    this.buf = this.buf.slice(s);
    this.bufMs += (s / SR) * 1000;
    return out;
  }
}
