// What tells a duet's two singers apart, per frame of the separated vocals (lyrics/voices.js):
// pitch (Hz, 0 when there's no clear pitch) by YIN (de Cheveigné & Kawahara, 2002) on the mono
// sum taken down to about 12 kHz; how cleanly periodic the voice is (YIN's dip: two voices at
// once are less clean than one); and its tone colour (12 MFCCs), which tells a man singing high
// from a woman at the same pitch (隔離 at 2:46); and how its overtones stand, which shows two
// voices an octave apart (they blend into what sounds, to the pitch tracker, like one clean voice).

const TARGET_RATE = 12000;
const MIN_HZ = 70, MAX_HZ = 1000;
const WINDOW_SEC = 0.03; // the window compared with itself, shifted (≥ 2 periods of MIN_HZ)
const THRESHOLD = 0.15; // YIN's dip threshold: below it, the shift is a period
const MIN_RMS = 0.01; // quieter frames aren't singing

const TONE_N = 1024, TONE_BANDS = 26, TONE_COEFFS = 12, TONE_LO = 100, TONE_HI = 8000;
// overtones: a long window (85 ms at 48 kHz) to resolve a low voice's harmonics, up to 6 kHz
const HARM_N = 4096, HARM_TOP = 6000, HARM_MAX = 16, HARM_TOL = 0.025;

/** Pitch per frame only (see voiceFrames). */
export function pitchEnvelope(l, r, frameSamples, rate) {
  return voiceFrames(l, r, frameSamples, rate).pitch;
}

/**
 * @param {Float32Array} l @param {Float32Array} r separated vocals
 * @param {number} frameSamples samples per output frame, at `rate`
 * @returns {{ pitch: Float32Array, dip: Float32Array, tone: Float32Array, lift: Float32Array, shr: Float32Array }}
 *   per frame (frames = floor(l.length / frameSamples)): Hz or 0; YIN's dip (0 clean … 1 none: no
 *   pitch found); 12 MFCCs per frame (frame k at k × 12), zeros where there's no pitch; and, where
 *   there's a pitch (else 0), the overtones: `lift`, how much stronger the even harmonics are than
 *   the odd ones beside them (log; ≈ 0 for one voice, up for a second voice an octave above), and
 *   `shr`, the energy halfway between harmonics against the harmonics' (log; up for a second
 *   voice an octave below)
 */
export function voiceFrames(l, r, frameSamples, rate) {
  const step = Math.max(1, Math.round(rate / TARGET_RATE));
  const sr = rate / step;
  // mono, averaged over `step` samples (a rough low-pass before taking every step-th)
  const n = Math.floor(l.length / step);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = i * step, e = k + step; k < e; k++) s += l[k] + r[k];
    x[i] = s / (2 * step);
  }
  const W = Math.round(WINDOW_SEC * sr), minLag = Math.floor(sr / MAX_HZ), maxLag = Math.ceil(sr / MIN_HZ);
  const frames = Math.floor(l.length / frameSamples);
  const out = new Float32Array(frames), dips = new Float32Array(frames).fill(1);
  const tone = new Float32Array(frames * TONE_COEFFS);
  const lift = new Float32Array(frames), shr = new Float32Array(frames);
  const d = new Float32Array(maxLag + 2);
  for (let f = 0; f < frames; f++) {
    const a = Math.floor((f * frameSamples) / step);
    if (a + W + maxLag + 1 > n) break;
    let energy = 0;
    for (let i = a; i < a + W; i++) energy += x[i] * x[i];
    if (Math.sqrt(energy / W) < MIN_RMS) continue;
    // cumulative mean normalized difference
    let running = 0;
    d[0] = 1;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      let s = 0;
      for (let i = a; i < a + W; i++) { const v = x[i] - x[i + tau]; s += v * v; }
      running += s;
      d[tau] = running > 0 ? (s * tau) / running : 1;
    }
    let tau = -1;
    for (let t = minLag; t <= maxLag; t++) {
      if (d[t] < THRESHOLD) {
        while (t + 1 <= maxLag && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) continue;
    // parabolic interpolation around the dip
    const y0 = d[tau - 1], y1 = d[tau], y2 = d[tau + 1];
    const den = y0 - 2 * y1 + y2;
    const shift = den !== 0 ? Math.max(-0.5, Math.min(0.5, (y0 - y2) / (2 * den))) : 0;
    out[f] = sr / (tau + shift);
    dips[f] = y1;
    mfcc(l, r, f * frameSamples, rate, tone, f * TONE_COEFFS);
    const h = overtones(l, r, f * frameSamples + frameSamples / 2, rate, out[f]);
    if (h) { lift[f] = h.lift; shr[f] = h.shr; }
  }
  return { pitch: out, dip: dips, tone, lift, shr };
}

let harmCache = null;
/** The overtones around sample `centre` (see voiceFrames), for a voice at f0 Hz; null if too short. */
function overtones(l, r, centre, rate, f0) {
  if (l.length < HARM_N) return null;
  if (!harmCache) {
    harmCache = { win: Float32Array.from({ length: HARM_N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / HARM_N)),
      re: new Float32Array(HARM_N), im: new Float32Array(HARM_N) };
  }
  const { win, re, im } = harmCache;
  const a = Math.max(0, Math.min(l.length - HARM_N, Math.round(centre - HARM_N / 2)));
  for (let i = 0; i < HARM_N; i++) { re[i] = ((l[a + i] + r[a + i]) / 2) * win[i]; im[i] = 0; }
  fft(re, im);
  const power = (hz) => { // the strongest bin within ±2.5% of hz
    const lo = Math.max(1, Math.floor((hz * (1 - HARM_TOL) * HARM_N) / rate));
    const hi = Math.min(HARM_N / 2 - 1, Math.ceil((hz * (1 + HARM_TOL) * HARM_N) / rate));
    let best = 0;
    for (let k = lo; k <= hi; k++) best = Math.max(best, re[k] * re[k] + im[k] * im[k]);
    return best;
  };
  const H = [];
  for (let k = 1; k <= HARM_MAX && k * f0 < HARM_TOP; k++) H.push(power(k * f0));
  let harm = 0, sub = 0;
  for (const p of H) harm += p;
  for (let k = 1; k <= H.length && (k - 0.5) * f0 < HARM_TOP; k++) sub += power((k - 0.5) * f0);
  // each even harmonic against the odd ones either side (so a spectrum falling off doesn't count),
  // where all three stand above the noise (within 40 dB of the strongest)
  const floor = Math.max(...H) * 1e-4;
  let lifted = 0, n = 0;
  for (let k = 2; k < H.length; k += 2) {
    const e = H[k - 1], o1 = H[k - 2], o2 = H[k];
    if (e > floor && o1 > floor && o2 > floor) { lifted += Math.log(e) - 0.5 * (Math.log(o1) + Math.log(o2)); n++; }
  }
  return { lift: n ? lifted / n : 0, shr: Math.log((sub + 1e-12) / (harm + 1e-12)) };
}

let melCache = null;
/** 12 MFCCs of the mono sum's TONE_N samples from `a`, written into out at `at` (zeros if short). */
function mfcc(l, r, a, rate, out, at) {
  if (a + TONE_N > l.length) return;
  if (!melCache || melCache.rate !== rate) {
    const mel = (f) => 2595 * Math.log10(1 + f / 700), inv = (m) => 700 * (10 ** (m / 2595) - 1);
    const edges = Array.from({ length: TONE_BANDS + 2 }, (_, k) => inv(mel(TONE_LO) + ((mel(TONE_HI) - mel(TONE_LO)) * k) / (TONE_BANDS + 1)));
    const bin = (f) => Math.round((f * TONE_N) / rate);
    const win = Float32Array.from({ length: TONE_N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / TONE_N));
    melCache = { rate, bands: Array.from({ length: TONE_BANDS }, (_, b) => [bin(edges[b]), bin(edges[b + 1]), bin(edges[b + 2])]), win,
      re: new Float32Array(TONE_N), im: new Float32Array(TONE_N) };
  }
  const { bands, win, re, im } = melCache;
  for (let i = 0; i < TONE_N; i++) { re[i] = ((l[a + i] + r[a + i]) / 2) * win[i]; im[i] = 0; }
  fft(re, im);
  const e = bands.map(([lo, mid, hi]) => {
    let s = 0;
    for (let k = lo; k <= hi; k++) {
      const w = k <= mid ? (k - lo) / Math.max(1, mid - lo) : (hi - k) / Math.max(1, hi - mid);
      s += w * (re[k] * re[k] + im[k] * im[k]);
    }
    return Math.log(s + 1e-10);
  });
  for (let j = 1; j <= TONE_COEFFS; j++) {
    let v = 0;
    for (let b = 0; b < TONE_BANDS; b++) v += e[b] * Math.cos((Math.PI * j * (b + 0.5)) / TONE_BANDS);
    out[at + j - 1] = v;
  }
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
