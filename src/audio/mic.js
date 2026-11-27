// Mic input stage: raw capture, make-up gain and a peak-safe soft clipper.
//
// Voice processing stays off: noise suppression and echo cancellation muffle a sustained sung
// note, and auto gain pumps. But a raw mic is ~20 dB quieter than a mastered YouTube track, so
// at unity gain the singer is buried; MIC_BOOST makes up that level, and the soft clipper keeps
// loud notes from hard-clipping now that there is headroom to spare.

export const MIC_CONSTRAINTS = Object.freeze({
  echoCancellation: false, noiseSuppression: false, autoGainControl: false, latency: 0,
});

/** Gain at "Mic volume 100%" (+18 dB); the slider's 200% is +24 dB. */
export const MIC_BOOST = 8;
const OLD_BOOST = 4; // mic volumes saved without a micBoost marker were set at this boost

/**
 * @param {{ micOn: boolean, micGain: number }} params
 * @param {boolean} passthrough non-watch page: no mic
 */
export function micLevel(params, passthrough) {
  return params.micOn && !passthrough ? params.micGain * MIC_BOOST : 0;
}

/**
 * WaveShaper curve over input −1…1: linear up to the knee, then a tanh roll-off that stays
 * below full scale. Zero latency (no oversampling).
 */
export function softClipCurve(n = 4097, knee = 0.6) {
  const curve = new Float32Array(n);
  const span = 1 - knee;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    curve[i] = a <= knee ? x : Math.sign(x) * (knee + span * Math.tanh((a - knee) / span));
  }
  return curve;
}

/**
 * Saved params → the same loudness at the current boost: a volume saved at an older boost is
 * rescaled (the old 200% is the new 100%), and the result is marked so it's rescaled only once.
 * @param {object|undefined} stored
 */
export function migrateMicParams(stored) {
  const p = { ...stored };
  if (p.micBoost !== MIC_BOOST && typeof p.micGain === 'number') {
    const from = typeof p.micBoost === 'number' ? p.micBoost : OLD_BOOST;
    p.micGain = Math.min(2, Math.round(p.micGain * from / MIC_BOOST * 100) / 100);
  }
  p.micBoost = MIC_BOOST;
  return p;
}

/** Setup-page level bar (0–100) for a raw mic RMS, as karaoke plays it at 100%: −60…0 dBFS. */
export function meterPercent(rms) {
  const level = rms * MIC_BOOST;
  if (!(level > 0)) return 0;
  const db = 20 * Math.log10(level);
  return Math.max(0, Math.min(100, (db + 60) / 60 * 100));
}
