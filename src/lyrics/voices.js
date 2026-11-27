// Who sings each line of a duet whose lyrics don't say: the lines fall into a lower and a higher
// voice by their pitch (from the separated vocals, audio/ai/pitch.js), and each line's voice print
// (audio/voice-worker.js) tells who sings it whatever the pitch. Only when the two groups stand
// clearly apart: one singer going higher in a chorus spreads smoothly, with no gap.

import { creditNames } from './singers.js';
import { GENDER_DIR, GENDER_MID } from './gender-print.js';

const STEP = 0.05; // s per pitch frame
const MIN_LINES = 4; // lines heard before choosing
const MIN_GROUP = 2; // lines in each voice
// the voices' typical pitches differ at least this much (≈ 5.3 semitones)… (one voice alone, its
// lower and higher lines: 1.31–1.34 apart in I See The Light; two singers 1.40–2.07)
const APART = 1.36;
const GAP = 1.15; // …and the highest low line and the lowest high line at least this much

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** Pitch frames (video time), as they arrive with the vocal loudness. */
export class PitchFrames {
  constructor() {
    this.frames = new Map(); // frame index → Hz (0: no pitch)
    this.heardUntil = -Infinity;
  }

  /** @param {Array<{ t: number, hz: number, dip?: number, tone?: ArrayLike<number>|null, lift?: number, shr?: number }>} frames */
  add(frames) {
    for (const { t, hz, dip = hz > 0 ? 0 : 1, tone = null, lift = null, shr = null } of frames) {
      this.frames.set(Math.round(t / STEP), { hz, dip, tone, lift, shr });
      if (t > this.heardUntil) this.heardUntil = t;
    }
  }

  /** Median pitch of the pitched frames in [a, b), or null if fewer than 5. */
  median(a, b) {
    return this.features(a, b)?.f0 ?? null;
  }

  /**
   * What the stretch [a, b) sounds like, or null if fewer than 5 frames have a pitch: median pitch
   * and cleanness (YIN's dip) of its pitched frames, the share of its frames with a pitch, and
   * the mean tone colour of the pitched frames (null if none was sent), and the median overtones
   * (audio/ai/pitch.js: lift, shr; null if none were sent).
   * @returns {{ f0: number, dip: number, pitched: number, tone: number[]|null, lift: number|null, shr: number|null }|null}
   */
  features(a, b) {
    const hz = [], dips = [], tones = [], lifts = [], shrs = [];
    let all = 0;
    for (let k = Math.ceil(a / STEP); k < b / STEP; k++) {
      const f = this.frames.get(k);
      if (!f) continue;
      all++;
      if (!(f.hz > 0)) continue;
      hz.push(f.hz); dips.push(f.dip);
      if (f.tone) tones.push(f.tone);
      if (f.lift !== null) { lifts.push(f.lift); shrs.push(f.shr); }
    }
    if (hz.length < 5) return null;
    const tone = tones.length ? Array.from(tones[0], (_, j) => tones.reduce((s, x) => s + x[j], 0) / tones.length) : null;
    return { f0: median(hz), dip: median(dips), pitched: Math.round((hz.length / all) * 100) / 100, tone,
      lift: lifts.length ? median(lifts) : null, shr: shrs.length ? median(shrs) : null };
  }

  clear() { this.frames.clear(); this.heardUntil = -Infinity; }
}

/**
 * @param {Array<number|null>} medians each line's median pitch (Hz), null if not heard
 * @returns {Array<'low'|'high'|null>} per line; all null unless two voices stand clearly apart
 */
export function voicesFromPitch(medians) {
  const heard = medians.map((m, i) => [Math.log(m), i]).filter(([v]) => Number.isFinite(v));
  const none = medians.map(() => null);
  if (heard.length < MIN_LINES) return none;
  // two groups (1-D k-means on log pitch, from the lowest and the highest line)
  const vs = heard.map(([v]) => v);
  let lo = Math.min(...vs), hi = Math.max(...vs), isHigh = [];
  for (let it = 0; it < 20; it++) {
    isHigh = vs.map((v) => v - lo > hi - v);
    const L = vs.filter((_, k) => !isHigh[k]), H = vs.filter((_, k) => isHigh[k]);
    if (!L.length || !H.length) return none;
    lo = L.reduce((a, b) => a + b) / L.length;
    hi = H.reduce((a, b) => a + b) / H.length;
  }
  const L = vs.filter((_, k) => !isHigh[k]), H = vs.filter((_, k) => isHigh[k]);
  if (L.length < MIN_GROUP || H.length < MIN_GROUP) return none;
  if (Math.exp(hi - lo) < APART || Math.exp(Math.min(...H) - Math.max(...L)) < GAP) return none;
  const out = [...none];
  heard.forEach(([, i], k) => { out[i] = isHigh[k] ? 'high' : 'low'; });
  return out;
}

// Both singing at once, the same words: the pitch tracker locks onto neither voice. The voice is
// less cleanly periodic, or has a pitch in few frames (隔離 at 1:14 and 2:24: dip 0.07–0.1,
// pitch in 21–50% of frames; one voice: dip ≤ 0.041).
const TOGETHER_DIP = 0.05, TOGETHER_PITCHED = 0.3;
// …but a raspy voice alone is that rough too (Die With A Smile: his lines 0.05–0.09, the song's
// typical line 0.07; both together 0.09–0.12): a line sung together is also rougher than the
// song's typical line by this much
const TOGETHER_REL = 1.2;
// A line pitched between the two voices' typical pitches is told by its tone colour, when that's
// this clear (the distance to her lines' tone minus his, in standard deviations): a man singing
// high (隔離 at 2:46: 231 Hz, tone +2.9; clear lines ±2–5).
const TONE_SURE = 2;
// Both an octave apart sound, to the pitch tracker, like one clean voice (十分愛's KTV video marks
// 11 such lines 合): her an octave above him lifts every second one of his overtones (lift: 0.5–2
// against −0.3–0.2 alone), him below her puts energy between hers (shr: −4.5 and up against −6 to
// −8; a breathy voice alone, as in APT. and Die With A Smile, reads −5 to −4.6).
const OCTAVE_LIFT = 0.45, OCTAVE_SHR = -4.5;
// Voice prints (cosine): a line whose print is nearer one voice's than the other's by this much is
// that singer's, whatever its pitch (隔離: his lines −0.5 to −0.7, hers +0.3 to +0.6; him singing
// high at 2:45, 232 Hz: −0.52); two voices whose prints are this alike can't be told by them.
const PRINT_SURE = 0.1, PRINTS_ALIKE = 0.85;
// …but a line sung well inside the other voice's range (beyond halfway from the middle to its
// typical pitch) needs a clearer print: 隔離 at 3:15, hers at 291 Hz by its subtitles, read −0.31
const PRINT_OVER = 0.4;
// Hz: a first guess, before the duet's own voices are known (men mostly sing below, women above)
const GUESS_LOW = 180, GUESS_HIGH = 270;
// …unless the line's voice print clearly sounds like a man's or a woman's, by this much along the
// direction from men's prints to women's (gender-print.js, from dev/gender-prints.mjs: across 11
// duets, each scored by a direction learned from the other 10, 229 of 251 solo lines on the right
// side of the middle; Bruno Mars singing at 240–415 Hz, −0.04 to −0.14)
const GENDER_SURE = 0.05;
const genderScore = (print) => {
  if (!print || print.length !== GENDER_DIR.length) return null;
  const n = Math.hypot(...print) || 1;
  return print.reduce((s, x, j) => s + (x / n) * GENDER_DIR[j], 0) - GENDER_MID;
};
const genderOf = (print) => {
  const g = genderScore(print);
  return g === null ? null : g <= -GENDER_SURE ? 'low' : g >= GENDER_SURE ? 'high' : null;
};
// Once the two voices are known, the singer of each line is told by that score against this
// duet's own two singers': their typical scores apart by this much, the line goes to the nearer.
// (Across 11 duets, each scored by a direction learned from the other 10, the two singers' lines
// separate almost perfectly within a song, though a woman's may score as low as 0: Rosé, Lady Gaga.)
const GENDER_APART = 0.06;
// A mix of both voices scores like the man's: a line as rough as a mix but scoring this far from
// the middle towards the woman's typical score (of the way there) is hers alone (Rosé's chant)
const GENDER_HERS = 0.75;

/**
 * Each line's voice from what its singing sounds like: 'low' / 'high' (by voice print, else by
 * pitch and by tone colour between the two), 'both' (the same words sung together), or null (not
 * heard, or in between while two voices aren't yet told apart: one sung alone gets a first guess by
 * pitch). Bracketed lines are never 'both': their bracket is the other singer's.
 * @param {Array<{ f0: number, dip: number, pitched: number, tone: number[]|null, lift?: number|null,
 *   shr?: number|null, print?: number[]|null }|null>} feats per line
 * @param {{ bracket?: boolean[] }} [opts] which lines have a bracketed part
 * @returns {{ voice: Array<'low'|'high'|'both'|null>, tone: Array<number|null>, print: Array<number|null>,
 *   centres: { low: number, high: number }|null }}
 *   tone: + sounds like the low voice; print: + sounds like the high voice (null: no prints to go
 *   by); centres: the two voices' typical pitches (Hz), once known
 */
export function voicesFromLines(feats, { bracket = [] } = {}) {
  const none = { voice: feats.map(() => null), tone: feats.map(() => null), print: feats.map(() => null), centres: null };
  const dips = feats.filter(Boolean).map((f) => f.dip).sort((a, b) => a - b);
  const roughAt = Math.max(TOGETHER_DIP, dips.length ? TOGETHER_REL * dips[Math.floor(dips.length / 2)] : 0);
  const unclean = (f) => f.dip >= roughAt || f.pitched < TOGETHER_PITCHED;
  const solo = feats.map((f, i) => (f && !unclean(f) ? i : -1)).filter((i) => i >= 0);
  // too few lines heard, or one voice only so far, to learn this duet's two voices: clearly low or
  // high lines get a guess (the look-ahead hears the first ~16 s before they're sung: 隔離's first
  // lines, 293 and 171 Hz), by its voice print when clear; an octave pair, by its overtones, sounds
  // like either voice alone: 'both'
  const guess = (f, i) => {
    if (!f || unclean(f)) return null;
    const g = genderOf(f.print);
    if (g === 'low' || (!g && f.f0 <= GUESS_LOW)) return !bracket[i] && f.lift != null && f.lift >= OCTAVE_LIFT ? 'both' : 'low';
    if (g === 'high' || (!g && f.f0 >= GUESS_HIGH)) return !bracket[i] && f.shr != null && f.shr >= OCTAVE_SHR ? 'both' : 'high';
    return null;
  };
  const guessed = { ...none, voice: feats.map(guess) };
  if (solo.length < MIN_LINES) return guessed;
  // the two voices' typical pitches (1-D k-means on log pitch over the lines sung alone)
  const vs = solo.map((i) => Math.log(feats[i].f0));
  let lo = Math.min(...vs), hi = Math.max(...vs), isHigh = [];
  for (let it = 0; it < 20; it++) {
    isHigh = vs.map((v) => v - lo > hi - v);
    const L = vs.filter((_, k) => !isHigh[k]), H = vs.filter((_, k) => isHigh[k]);
    if (!L.length || !H.length) return guessed;
    lo = L.reduce((a, b) => a + b) / L.length;
    hi = H.reduce((a, b) => a + b) / H.length;
  }
  // (one voice so far, as when a duet opens with a verse sung alone: the first guess)
  if (isHigh.filter(Boolean).length < MIN_GROUP || isHigh.filter((h) => !h).length < MIN_GROUP || Math.exp(hi - lo) < APART) return guessed;
  const mid = (lo + hi) / 2;
  const octave = (f) => (Math.log(f.f0) < mid ? f.lift != null && f.lift >= OCTAVE_LIFT : f.shr != null && f.shr >= OCTAVE_SHR);
  const together = (f, i) => !bracket[i] && (unclean(f) || octave(f));
  const print = voicePrints(feats, (f, i) => !together(f, i) && !unclean(f), lo, hi, mid);
  // tone colour: the lines at or beyond each voice's typical pitch teach what each sounds like
  const tone = feats.map(() => null);
  const withTone = solo.filter((i) => feats[i].tone);
  // (the outer half of each voice's pitches: clearly his, clearly hers)
  const lowRef = withTone.filter((i) => Math.log(feats[i].f0) <= (lo + mid) / 2);
  const highRef = withTone.filter((i) => Math.log(feats[i].f0) >= (hi + mid) / 2);
  if (lowRef.length >= MIN_GROUP && highRef.length >= MIN_GROUP) {
    const D = feats[withTone[0]].tone.length;
    const mu = Array.from({ length: D }, (_, j) => withTone.reduce((a, i) => a + feats[i].tone[j], 0) / withTone.length);
    const sd = mu.map((m, j) => Math.sqrt(withTone.reduce((a, i) => a + (feats[i].tone[j] - m) ** 2, 0) / withTone.length) || 1);
    const z = (t) => t.map((v, j) => (v - mu[j]) / sd[j]);
    const centre = (idx) => mu.map((_, j) => idx.reduce((a, i) => a + z(feats[i].tone)[j], 0) / idx.length);
    const cLow = centre(lowRef), cHigh = centre(highRef);
    const dist = (a, b) => Math.sqrt(a.reduce((s, v, j) => s + (v - b[j]) ** 2, 0));
    feats.forEach((f, i) => { if (f?.tone) { const v = z(f.tone); tone[i] = Math.round((dist(v, cHigh) - dist(v, cLow)) * 100) / 100; } });
  }
  // the two singers' typical scores (1-D k-means over the lines sung alone)
  const gs = solo.filter((i) => !together(feats[i], i)).map((i) => genderScore(feats[i].print)).filter((g) => g !== null);
  let gMid = null, gHer = null;
  if (gs.length >= 2 * MIN_GROUP) {
    let a = Math.min(...gs), b = Math.max(...gs);
    for (let it = 0; it < 20; it++) {
      const A = gs.filter((g) => g - a <= b - g), B = gs.filter((g) => g - a > b - g);
      if (!A.length || !B.length) break;
      a = A.reduce((x, y) => x + y) / A.length;
      b = B.reduce((x, y) => x + y) / B.length;
    }
    if (b - a >= GENDER_APART) { gMid = (a + b) / 2; gHer = b; }
  }
  const voice = feats.map((f, i) => {
    if (!f) return null;
    const g = gMid === null ? null : genderScore(f.print);
    if (together(f, i)) return g !== null && !octave(f) && g >= gMid + GENDER_HERS * (gHer - gMid) ? 'high' : 'both';
    if (g !== null) return g > gMid ? 'high' : 'low';
    const v = Math.log(f.f0);
    if (print[i] !== null) {
      const deepOther = print[i] > 0 ? v <= (lo + mid) / 2 : v >= (hi + mid) / 2;
      if (Math.abs(print[i]) >= (deepOther ? PRINT_OVER : PRINT_SURE)) return print[i] > 0 ? 'high' : 'low';
    }
    const between = v > lo && v < hi;
    if (between && tone[i] !== null && Math.abs(tone[i]) >= TONE_SURE) return tone[i] > 0 ? 'low' : 'high';
    return v < mid ? 'low' : 'high';
  });
  return { voice, tone, print, centres: { low: Math.exp(lo), high: Math.exp(hi) } };
}

const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
const cos = (a, b) => a.reduce((s, x, j) => s + x * b[j], 0);
const centroid = (vs) => unit(vs[0].map((_, j) => vs.reduce((s, v) => s + v[j], 0) / vs.length));

/**
 * Each line's voice print against the two voices' (+ nearer hers): the lines sung alone at or
 * beyond each voice's typical pitch teach them, then every line sung alone joins the nearer one.
 * All null when too few, or when the two voices' prints are too alike.
 */
function voicePrints(feats, alone, lo, hi, mid) {
  const out = feats.map(() => null);
  const ok = feats.map((f, i) => (f?.print && alone(f, i) ? i : -1)).filter((i) => i >= 0);
  const p = (i) => unit(feats[i].print);
  let L = ok.filter((i) => Math.log(feats[i].f0) <= (lo + mid) / 2), H = ok.filter((i) => Math.log(feats[i].f0) >= (hi + mid) / 2);
  if (L.length < MIN_GROUP || H.length < MIN_GROUP) return out;
  let cL = centroid(L.map(p)), cH = centroid(H.map(p));
  for (let it = 0; it < 5; it++) {
    L = ok.filter((i) => cos(p(i), cL) >= cos(p(i), cH)); H = ok.filter((i) => cos(p(i), cL) < cos(p(i), cH));
    if (L.length < MIN_GROUP || H.length < MIN_GROUP) break;
    cL = centroid(L.map(p)); cH = centroid(H.map(p));
  }
  if (cos(cL, cH) > PRINTS_ALIKE) return out;
  feats.forEach((f, i) => { if (f?.print) out[i] = Math.round((cos(unit(f.print), cH) - cos(unit(f.print), cL)) * 100) / 100; });
  return out;
}

const PRINT_SEC = 2; // each voice print hears this long (audio/voice-worker.js)
const PRINT_WITHIN = 1.25; // s of a window within a line for it to hear that line (most of it)

/** Voice prints of the separated vocals (video time): one per window of PRINT_SEC from t. */
export class PrintWindows {
  constructor() { this.windows = []; }

  /** @param {Array<{ t: number, emb: ArrayLike<number> }>} ws */
  add(ws) {
    for (const { t, emb } of ws) {
      this.windows = this.windows.filter((w) => Math.abs(w.t - t) > 0.05);
      this.windows.push({ t, emb: Array.from(emb) });
    }
  }

  /** The mean print (unit length) of the windows mostly within [a, b], or null if none. (Lines of
   *  1.5–2.5 s, as in I See The Light, seldom hold a whole window.) */
  mean(a, b) {
    const ws = this.windows.filter((w) => Math.min(b, w.t + PRINT_SEC) - Math.max(a, w.t) >= PRINT_WITHIN - 1e-9);
    return ws.length ? centroid(ws.map((w) => unit(w.emb))) : null;
  }

  clear() { this.windows = []; }
}

const RUN_MERGE = 0.3, RUN_MIN = 0.3; // s: other-voice frames this close are one run; shorter runs are blips

/**
 * Where the other singer is heard in [a, b): frames whose pitch is nearer the other voice's typical
 * pitch than this line's own voice's, or that sound like two voices at once (TOGETHER_DIP). A
 * duet's bracketed part is the other singer's: this says when it's sung (隔離 at 2:41: from
 * 161.25 s, before its line began at 162.1 s).
 * @param {PitchFrames} p @param {{ own: number, other: number }} hz the two voices' typical pitches
 * @returns {Array<[number, number]>} runs, in time order
 */
export function otherVoiceRuns(p, a, b, { own, other }) {
  const runs = [];
  for (let k = Math.ceil(a / STEP); k < b / STEP; k++) {
    const f = p.frames.get(k);
    if (!f || !(f.hz > 0)) continue;
    const isOther = Math.abs(Math.log(f.hz / other)) < Math.abs(Math.log(f.hz / own)) || f.dip >= TOGETHER_DIP;
    if (!isOther) continue;
    const t = k * STEP, last = runs.at(-1);
    if (last && t - last[1] <= RUN_MERGE) last[1] = t + STEP; else runs.push([t, t + STEP]);
  }
  return runs.filter(([x, y]) => y - x >= RUN_MIN - 1e-9);
}

/** Two singers, by the artist credit ("A & B") or the title ("Duet", "feat."). */
export function isDuet(artist, title) {
  return creditNames(artist).length >= 2 || /\bduet\b|合唱|對唱|\bfeat\.?\s|\bft\.\s|\bwith\b/i.test(title || '');
}

const SWEEP_LEAD = 0.3; // s before its start that a line counts as being sung

/**
 * New voice labels: from this check where it's clear, for lines not begun yet; a line being sung
 * or sung already keeps its voice (its colour mustn't change mid-sweep, and the label of the line
 * after depends on it), and a line this check can't place keeps what it was given. A line may
 * change until its span starts (the page starts it when the line appears on screen).
 * @param {{ current: Array<string|null>, voice: Array<string|null>, spans: Array<[number, number]>, now: number }} o
 */
export function assignVoices({ current, voice, spans, now }) {
  return current.map((c, i) => {
    const [a] = spans[i];
    if (now >= a - SWEEP_LEAD) return c ?? null;
    return voice[i] ?? c ?? null;
  });
}

const HEARD_SHARE = 0.6, HEARD_MIN_SEC = 1.5;

/**
 * What line [a, b] sounds like, from as much of it as is heard yet: a line's voice is fixed when it
 * appears, which can be before the look-ahead has heard all of it (十分愛 at 2:32: shown 15 s
 * ahead). Null until most of it (HEARD_SHARE, and HEARD_MIN_SEC) is heard.
 * @param {PitchFrames} pitch @param {PrintWindows|null} prints
 * @returns {ReturnType<PitchFrames['features']> & { print: number[]|null } | null}
 */
export function heardLine(pitch, prints, a, b) {
  const until = Math.min(b, pitch.heardUntil);
  if (until < b && (until - a < HEARD_MIN_SEC || until - a < HEARD_SHARE * (b - a))) return null;
  const f = pitch.features(a, until);
  return f && { ...f, print: prints ? prints.mean(a, until) : null };
}
