// Detects mono audio (left and right nearly identical), where center-cancel removes everything.

export class MonoDetector {
  constructor({ sampleRate, windowSec = 0.5, holdSec = 3, threshold = 0.98, silenceRms = 1e-3 }) {
    this.windowSize = Math.round(sampleRate * windowSec);
    this.windowsNeeded = Math.round(holdSec / windowSec);
    this.threshold = threshold;
    this.silenceRms = silenceRms;
    this.monoWindows = 0;
    this.#reset();
  }

  #reset() {
    this.n = 0; this.sl = 0; this.sr = 0; this.sll = 0; this.srr = 0; this.slr = 0;
  }

  /** @param {Float32Array} l @param {Float32Array} r */
  update(l, r) {
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = r[i];
      this.sl += a; this.sr += b; this.sll += a * a; this.srr += b * b; this.slr += a * b;
      if (++this.n === this.windowSize) this.#closeWindow();
    }
  }

  #closeWindow() {
    const { n, sl, sr, sll, srr, slr } = this;
    this.#reset();
    const rms = Math.sqrt((sll + srr) / (2 * n));
    if (rms < this.silenceRms) return; // silence neither proves nor disproves mono
    const cov = slr - sl * sr / n;
    const vl = sll - sl * sl / n, vr = srr - sr * sr / n;
    const corr = vl > 0 && vr > 0 ? cov / Math.sqrt(vl * vr) : 1;
    this.monoWindows = corr > this.threshold ? this.monoWindows + 1 : 0;
  }

  get isMono() {
    return this.monoWindows >= this.windowsNeeded;
  }
}
