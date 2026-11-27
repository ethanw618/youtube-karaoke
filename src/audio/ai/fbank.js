// Log mel filterbank features as Kaldi computes them (what speaker-embedding models are trained
// on, audio/voice-worker.js): 16 kHz audio, 25 ms frames every 10 ms, DC removed, pre-emphasis
// 0.97, Povey window, 512-point power spectrum, 80 triangular mel bands 20 Hz–8 kHz, log; then the
// mean over time taken out of each band.

export const BANDS = 80;
const SR = 16000, FRAME = 400, SHIFT = 160, NFFT = 512, LO_HZ = 20, HI_HZ = 8000, PREEMPH = 0.97;
const FLOOR = 1.1920929e-7; // float epsilon, as Kaldi

const POVEY = Float32Array.from({ length: FRAME }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1))) ** 0.85);
const mel = (f) => 1127 * Math.log(1 + f / 700);
const BANK = (() => {
  const lo = mel(LO_HZ), d = (mel(HI_HZ) - lo) / (BANDS + 1);
  return Array.from({ length: BANDS }, (_, b) => {
    const l = lo + b * d, c = l + d, r = c + d;
    const w = [];
    for (let k = 0; k <= NFFT / 2; k++) {
      const m = mel((k * SR) / NFFT);
      if (m > l && m < r) w.push([k, m <= c ? (m - l) / d : (r - m) / d]);
    }
    return w;
  });
})();

/**
 * @param {Float32Array} x mono audio at 16 kHz, in the scale the model wants
 * @returns {{ data: Float32Array, T: number }|null} T frames × BANDS (frame t at t × BANDS); null
 *   if shorter than one frame
 */
export function fbank(x) {
  const T = Math.floor((x.length - FRAME) / SHIFT) + 1;
  if (T < 1) return null;
  const out = new Float32Array(T * BANDS);
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT), fr = new Float32Array(FRAME);
  for (let t = 0; t < T; t++) {
    let m = 0;
    for (let i = 0; i < FRAME; i++) { fr[i] = x[t * SHIFT + i]; m += fr[i]; }
    m /= FRAME;
    for (let i = 0; i < FRAME; i++) fr[i] -= m;
    for (let i = FRAME - 1; i > 0; i--) fr[i] -= PREEMPH * fr[i - 1];
    fr[0] -= PREEMPH * fr[0];
    re.fill(0); im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = fr[i] * POVEY[i];
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      for (const [k, w] of BANK[b]) s += w * (re[k] * re[k] + im[k] * im[k]);
      out[t * BANDS + b] = Math.log(Math.max(s, FLOOR));
    }
  }
  for (let b = 0; b < BANDS; b++) {
    let s = 0;
    for (let t = 0; t < T; t++) s += out[t * BANDS + b];
    s /= T;
    for (let t = 0; t < T; t++) out[t * BANDS + b] -= s;
  }
  return { data: out, T };
}

/** In-place radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, h = len / 2;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < h; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const xr = re[i + k + h] * wr - im[i + k + h] * wi, xi = re[i + k + h] * wi + im[i + k + h] * wr;
        re[i + k + h] = re[i + k] - xr; im[i + k + h] = im[i + k] - xi;
        re[i + k] += xr; im[i + k] += xi;
      }
    }
  }
}
