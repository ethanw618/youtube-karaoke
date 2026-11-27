// Signal processing around the HT-Demucs model: FFT, the model's STFT/iSTFT, and resampling.
//
// demucsStft / demucsIstft are ported from demucs-web 1.0.2 (src/fft.js, src/processor.js:
// prepareModelInput, standaloneMask, standaloneIspec), MIT License, Copyright (c) 2024
// timcsy (https://github.com/timcsy/demucs-web). Permission is hereby granted, free of charge,
// to any person obtaining a copy of this software... (full MIT text: vendor/demucs-web-LICENSE).

const N_FFT = 4096;
const HOP = 1024;
const SEGMENT = 343980; // model input length at 44.1 kHz
const BINS = 2048;
const FRAMES = 336;
const PAD = Math.floor(HOP / 2) * 3; // 1536
const CENTER = N_FFT / 2; // 2048

const hann = new Float64Array(N_FFT);
for (let i = 0; i < N_FFT; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N_FFT));

const twiddleCache = new Map();
function twiddles(n) {
  let t = twiddleCache.get(n);
  if (!t) {
    t = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let k = 0; k < n / 2; k++) {
      t.cos[k] = Math.cos((-2 * Math.PI * k) / n);
      t.sin[k] = Math.sin((-2 * Math.PI * k) / n);
    }
    twiddleCache.set(n, t);
  }
  return t;
}

/** In-place radix-2 FFT. `inverse` includes the 1/n scaling. */
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const { cos, sin } = twiddles(n);
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step], wi = sign * sin[j * step];
        const a = i + j, b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

function reflectPad(x, left, right) {
  const n = x.length;
  const out = new Float32Array(left + n + right);
  for (let i = 0; i < left; i++) out[i] = x[Math.min(left - i, n - 1)];
  out.set(x, left);
  for (let i = 0; i < right; i++) out[left + n + i] = x[Math.max(0, n - 2 - i)];
  return out;
}

/** STFT of one channel as the model expects, writing re/im into `spec` at channel offsets. */
function channelStft(x, spec, reCh, imCh) {
  const le = Math.ceil(SEGMENT / HOP);
  const padRight = PAD + le * HOP - SEGMENT;
  const padded = reflectPad(reflectPad(x, PAD, padRight), CENTER, CENTER);
  const scale = 1 / Math.sqrt(N_FFT);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let f = 0; f < FRAMES; f++) {
    const start = (f + 2) * HOP; // frames 2..337
    for (let i = 0; i < N_FFT; i++) { re[i] = padded[start + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < BINS; b++) {
      spec[reCh * BINS * FRAMES + b * FRAMES + f] = re[b] * scale;
      spec[imCh * BINS * FRAMES + b * FRAMES + f] = im[b] * scale;
    }
  }
}

/**
 * Model `mag` input for one 343,980-sample stereo segment (44.1 kHz).
 * @returns {Float32Array} 4·2048·336, layout [ch][bin][frame], ch = [Lre, Lim, Rre, Rim]
 */
export function demucsStft(left, right) {
  const spec = new Float32Array(4 * BINS * FRAMES);
  channelStft(left, spec, 0, 1);
  channelStft(right, spec, 2, 3);
  return spec;
}

function channelIstft(spec, reCh, imCh) {
  const frames = FRAMES + 4; // two empty frames on each side
  const length = (frames - 1) * HOP + N_FFT;
  const out = new Float64Array(length);
  const wsum = new Float64Array(length);
  const scale = Math.sqrt(N_FFT);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let pf = 0; pf < frames; pf++) {
    re.fill(0); im.fill(0);
    const f = pf - 2;
    if (f >= 0 && f < FRAMES) {
      for (let b = 0; b < BINS; b++) {
        re[b] = spec[reCh * BINS * FRAMES + b * FRAMES + f];
        im[b] = spec[imCh * BINS * FRAMES + b * FRAMES + f];
      }
      for (let b = 1; b < BINS; b++) { re[N_FFT - b] = re[b]; im[N_FFT - b] = -im[b]; } // Nyquist bin stays 0
      fft(re, im, true);
    }
    const start = pf * HOP;
    for (let i = 0; i < N_FFT; i++) {
      out[start + i] += re[i] * hann[i] * scale;
      wsum[start + i] += hann[i] * hann[i];
    }
  }
  const result = new Float32Array(SEGMENT);
  const offset = CENTER + PAD; // 3584
  for (let i = 0; i < SEGMENT; i++) {
    const w = wsum[offset + i];
    result[i] = w > 1e-8 ? out[offset + i] / w : 0;
  }
  return result;
}

/**
 * Time-domain signal for one stem's spectrogram (the model's `x` output for one stem).
 * @param {Float32Array} spec 4·2048·336, layout [ch][bin][frame]
 */
export function demucsIstft(spec) {
  return { left: channelIstft(spec, 0, 1), right: channelIstft(spec, 2, 3) };
}

const TAPS = 32;

/**
 * Whole-buffer windowed-sinc resampler (32 taps, Hann). Edges are zero-padded.
 * @returns {Float32Array} of length outLength
 */
export function resample(x, fromRate, toRate, outLength) {
  const ratio = fromRate / toRate; // input samples per output sample
  const cutoff = Math.min(1, toRate / fromRate);
  const half = (TAPS / 2) / cutoff;
  const out = new Float32Array(outLength);
  for (let j = 0; j < outLength; j++) {
    const pos = j * ratio;
    const k0 = Math.ceil(pos - half), k1 = Math.floor(pos + half);
    let acc = 0, norm = 0;
    for (let k = k0; k <= k1; k++) {
      const d = pos - k;
      const sx = Math.PI * cutoff * d;
      const sinc = d === 0 ? 1 : Math.sin(sx) / sx;
      const w = 0.5 * (1 + Math.cos((Math.PI * d) / half));
      const h = sinc * w;
      norm += h;
      if (k >= 0 && k < x.length) acc += x[k] * h;
    }
    out[j] = norm ? acc / norm : 0;
  }
  return out;
}
