// Lyrics auto-sync: finds the time shift d such that "singing heard at video time t" best matches
// "a lyric line is showing at album time t − d", from the AI's separated-vocal loudness.
//
//   - 10 Hz grid; a frame is voiced when louder than an adaptive threshold.
//   - Searches d ∈ [−30, +90] s in 0.1 s steps by correlation. The first lock uses everything
//     heard; once locked, the latest 60 s refine it.
//   - Locks when the best score ≥ 0.3, beats the best *separate* peak by ≥ 0.1 (not just the
//     main peak's slopes), and ≥ 6 s of the singing falls on lyric lines at that shift (Not Like
//     Us: one 3 s line laid over a sung intro the lyrics leave out locked 20.8 s early).
//   - Moves to a different shift only after it wins twice in a row (follows edits in the video
//     without jitter). Before any lock, the first singing, if quiet comes before it, gives a
//     tentative shift.

const STEP = 10; // grid frames per second
const VOICED_FLOOR = 0.01; // RMS; real singing in the separated track measured 0.03–0.11
const MIN_D = -30, MAX_D = 90;
const WINDOW = 60 * STEP; // recent window: refining and following edits
const GLOBAL_WINDOW = 300 * STEP; // first lock: everything heard
const SMOOTH = 3; // ±0.3 s
const VALLEY = 0.05; // dip needed between two peaks for them to count as rivals
const MIN_VOICED = 6 * STEP;
const LOCK_SCORE = 0.3, LOCK_MARGIN = 0.1;
const SWITCH_WINS = 2, SAME = 0.3;
const REGION = 4, ANCHOR_KEEP = 6; // s, anchors remembered
const REGION_SLACK = 3; // s: anchors are coarse, so the first lock may land a little outside
const SWITCH_WINS_OUTSIDE = 3; // leaving a confirmed region needs more evidence
const EDGE_LOOK = 3; // s beyond a restricted search checked for a higher peak
// Inside a region, loudness may only move the lock away from it with a peak that stands out:
// lyrics whose lines run back to back (no gaps) give a nearly flat loudness score, whose highest
// point says nothing (a real MV locked two lines late that way while the transcription was right).
const PROMINENCE = 0.1, PROMINENCE_SPAN = 2; // score drop needed, within ± this many s
const FINE = 1.5; // s: a lock this close to the region needs no re-check when the region changes
const MAX_EDIT = 30; // s: once locked, edits in the video move the lyrics by at most this much
const ONSET_RUN = 0.5 * STEP, QUIET = 3 * STEP, QUIET_MAX_VOICED = 0.15;
const ONSET_FROM_START = 3 * STEP; // onset guesses only when listening began near the video's start
// Loudness places lyrics by their breaks: lyrics whose every line runs into the next (some word-
// timed lyric files) leave it only where loud singing begins, which a quiet opening hides (1st of
// tha Month: locked 22 s late on the louder entry at 37 s). Without a break this long it only guesses.
const BREAK = 2; // s

export class AutoSync {
  /** @param {Array<{ start: number, end: number }>} lines lyric lines in album time */
  constructor(lines) {
    this.lines = lines;
    const end = Math.ceil(Math.max(0, ...lines.map((l) => l.end)) * STEP) + 1;
    this.active = new Uint8Array(end);
    for (const l of lines) {
      for (let k = Math.max(0, Math.ceil(l.start * STEP)); k < l.end * STEP && k < end; k++) this.active[k] = 1;
    }
    this.frames = new Map(); // grid index → loudness
    this.kMax = -Infinity;
    // where the newest frames heard are: what "the latest 60 s" means (after a jump back in the
    // video, not the farthest point heard before it)
    this.kAt = -Infinity;
    this.kMin = Infinity;
    this.state = 'listening';
    this.offset = null;
    this.confidence = 0;
    this.pending = null;
    this.pendingWins = 0;
    this.anchors = []; // shifts suggested by transcription matches
    this.region = null; // confirmed by two agreeing anchors: auto-sync stays within ±4 s of it
    const sorted = [...lines].sort((a, b) => a.start - b.start);
    this.hasBreaks = sorted.some((l, i) => i > 0 && l.start - sorted[i - 1].end >= BREAK);
  }

  /**
   * A transcription matched some lyric lines, suggesting shift d (accurate to a few seconds).
   * Two anchors agreeing within 4 s confirm a region; a single anchor never moves anything.
   */
  addAnchor({ d }) {
    if (!Number.isFinite(d) || d < MIN_D || d > MAX_D) return;
    this.anchors.push(d);
    const agree = this.anchors.slice(-ANCHOR_KEEP).filter((x) => Math.abs(x - d) <= REGION);
    if (agree.length < 2) return;
    const mean = Math.round((agree.reduce((a, b) => a + b, 0) / agree.length) * 100) / 100;
    this.region = mean;
    if (this.state === 'locked' && Math.abs(this.offset - mean) > FINE) {
      // an edit in the video, or a lock loudness got wrong: check it again against the region
      this.state = 'tentative';
      this.offset = mean;
      this.pending = null;
      this.pendingWins = 0;
    }
  }

  /** @param {Array<{ t: number, v: number }>} frames t in video seconds */
  add(frames) {
    let last = -Infinity;
    for (const { t, v } of frames) {
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      const k = Math.round(t * STEP);
      this.frames.set(k, Math.max(v, this.frames.get(k) ?? 0));
      if (k > this.kMax) this.kMax = k;
      if (k < this.kMin) this.kMin = k;
      if (k > last) last = k;
    }
    if (Number.isFinite(last)) this.kAt = last;
  }

  #threshold() {
    const vals = Float32Array.from(this.frames.values()).sort();
    const p99 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.99))];
    // Absolute floor: the separated vocal track carries faint hiss (~0.002–0.007 RMS) even when
    // nobody sings, and early on nothing louder has been heard to scale against.
    return Math.max(VOICED_FLOOR, 0.3 * p99);
  }

  #onset(thr) {
    const ks = [...this.frames.keys()].sort((a, b) => a - b);
    const voiced = (k) => (this.frames.get(k) ?? 0) > thr;
    // only the first run of singing: a later one after a pause isn't the first line either (Not
    // Like Us: after an intro the lyrics leave out and a pause, an ad-lib gave a guess 8 s late)
    for (let i = 0; i + ONSET_RUN <= ks.length; i++) {
      const k = ks[i];
      let run = true;
      for (let j = 0; j < ONSET_RUN; j++) if (ks[i + j] !== k + j || !voiced(k + j)) { run = false; break; }
      if (!run) continue;
      if (i < QUIET) return null;
      let loud = 0;
      for (let q = k - QUIET; q < k; q++) if (voiced(q)) loud++;
      return loud <= QUIET * QUIET_MAX_VOICED ? k / STEP : null;
    }
    return null;
  }

  /**
   * Correlation of "singing heard" with "lyric line showing" for every shift, over frames after
   * minK, up to where the newest ones are (kAt). `second` is the best *separate* peak (a real dip between it and the best one):
   * the main peak's own slopes (shifts slightly off, still overlapping most of each line) don't
   * count against it.
   */
  #score(minK, thr, range = null) {
    const ts = [], vv = [];
    for (const [k, v] of this.frames) {
      if (k > minK && k <= this.kAt) { ts.push(k); vv.push(v > thr ? 1 : 0); }
    }
    const n = ts.length;
    const sumV = vv.reduce((a, b) => a + b, 0);
    const scores = new Float32Array((MAX_D - MIN_D) * STEP + 1);
    const onLines = new Uint16Array(scores.length); // singing frames that fall on a lyric line
    let best = -Infinity, bestI = 0;
    for (let i = 0; i < scores.length; i++) {
      const dk = MIN_D * STEP + i;
      let sumA = 0, sumVA = 0;
      for (let j = 0; j < n; j++) {
        const x = ts[j] - dk;
        const a = x >= 0 && x < this.active.length ? this.active[x] : 0;
        sumA += a;
        sumVA += a & vv[j];
      }
      const den = Math.sqrt((n * sumV - sumV * sumV) * (n * sumA - sumA * sumA));
      const s = den > 0 ? (n * sumVA - sumV * sumA) / den : 0;
      scores[i] = s;
      onLines[i] = sumVA;
      if (s > best) { best = s; bestI = i; }
    }
    // Compare peaks on a lightly smoothed curve, and only count a rival peak if a real dip
    // separates it from the best one — bumps on the main peak's own slopes are not rivals.
    const sm = new Float32Array(scores.length);
    for (let i = 0; i < scores.length; i++) {
      let acc = 0, cnt = 0;
      for (let j = Math.max(0, i - SMOOTH); j <= Math.min(scores.length - 1, i + SMOOTH); j++) { acc += scores[j]; cnt++; }
      sm[i] = acc / cnt;
    }
    // optionally look for the best shift only within [range.from, range.to]
    const iFrom = range ? Math.max(0, Math.round((range.from - MIN_D) * STEP)) : 0;
    const iTo = range ? Math.min(sm.length - 1, Math.round((range.to - MIN_D) * STEP)) : sm.length - 1;
    bestI = iFrom;
    for (let i = iFrom + 1; i <= iTo; i++) if (sm[i] > sm[bestI]) bestI = i;
    best = sm[bestI];
    let second = -Infinity;
    const lo = range?.rivalsInRange ? Math.max(1, iFrom) : 1;
    const hi = range?.rivalsInRange ? Math.min(sm.length - 2, iTo) : sm.length - 2;
    for (const dir of [-1, 1]) {
      let valley = best;
      for (let i = bestI + dir; i >= lo && i <= hi; i += dir) {
        valley = Math.min(valley, sm[i]);
        const isPeak = sm[i] >= sm[i - 1] && sm[i] >= sm[i + 1];
        if (isPeak && sm[i] - valley >= VALLEY && sm[i] > second) second = sm[i];
      }
    }
    // precise position: the raw maximum right around the smoothed peak
    let exactI = bestI;
    for (let i = Math.max(0, bestI - SMOOTH); i <= Math.min(scores.length - 1, bestI + SMOOTH); i++) {
      if (scores[i] > scores[exactI]) exactI = i;
    }
    const scoreAt = (d) => {
      const i = Math.round((d - MIN_D) * STEP);
      return i >= 0 && i < sm.length ? sm[i] : -Infinity;
    };
    // In a restricted search, a higher score just beyond the edge means the best here is only the
    // slope of a peak outside: not trustworthy.
    let atEdge = false;
    if (range) {
      const beyond = EDGE_LOOK * STEP;
      for (let i = Math.max(0, iFrom - beyond); i < iFrom; i++) if (sm[i] > best) atEdge = true;
      for (let i = iTo + 1; i <= Math.min(sm.length - 1, iTo + beyond); i++) if (sm[i] > best) atEdge = true;
    }
    // how far the score falls on both sides of the peak (a flat or sloping score barely falls)
    const w = PROMINENCE_SPAN * STEP;
    let leftMin = best, rightMin = best;
    for (let i = Math.max(0, bestI - w); i < bestI; i++) leftMin = Math.min(leftMin, sm[i]);
    for (let i = bestI + 1; i <= Math.min(sm.length - 1, bestI + w); i++) rightMin = Math.min(rightMin, sm[i]);
    const prominence = best - Math.max(leftMin, rightMin);
    return { best, bestD: (MIN_D * STEP + exactI) / STEP, second, voiced: sumV, onLines: onLines[exactI], scoreAt, atEdge, prominence };
  }

  /** @returns {{ offset: number|null, state: 'listening'|'tentative'|'locked', confidence: number }} */
  estimate() {
    if (this.frames.size === 0 || this.lines.length === 0) return this.#result();
    const thr = this.#threshold();

    // The first onset is the first sung line only if we heard the song from (near) its start.
    if (this.state !== 'locked' && this.kMin <= ONSET_FROM_START && this.anchors.length === 0) {
      const onset = this.#onset(thr);
      if (onset !== null) {
        const d = Math.round((onset - this.lines[0].start) * STEP) / STEP;
        if (d >= MIN_D && d <= MAX_D) {
          this.state = 'tentative';
          this.offset = d;
        }
      }
    }

    const confident = (r) => !r.atEdge && r.voiced >= MIN_VOICED && r.onLines >= MIN_VOICED && r.best >= LOCK_SCORE && r.best - r.second >= LOCK_MARGIN;

    if (this.state !== 'locked') {
      // First lock: use everything heard (up to 5 min), so the right shift stands out clearly.
      if (this.region !== null) { this.state = 'tentative'; this.offset = this.offset ?? this.region; }
      if (this.region !== null && Math.abs(this.offset - this.region) > REGION) this.offset = this.region;
      const inRegion = this.region !== null
        ? { from: this.region - REGION - REGION_SLACK, to: this.region + REGION + REGION_SLACK, rivalsInRange: true } : null;
      const all = this.#score(this.kAt - GLOBAL_WINDOW, thr, inRegion);
      this.confidence = Math.max(0, all.best);
      const trusted = this.region === null || all.prominence >= PROMINENCE;
      if (confident(all) && trusted && (this.hasBreaks || this.region !== null)) {
        this.state = 'locked';
        this.offset = all.bestD;
      } else if (confident(all) && this.region === null) {
        // lyrics without breaks: where loud singing begins is only a guess
        this.state = 'tentative';
        this.offset = all.bestD;
      } else if (this.region !== null && !all.atEdge && all.voiced >= MIN_VOICED) {
        // Loudness can't place it more precisely, and doesn't point elsewhere: the transcription's
        // shift stands.
        this.state = 'locked';
        this.offset = this.region;
      }
      return this.#result();
    }

    // Locked: the latest 60 s refine the shift and follow edits in the video. A new shift must
    // beat the current one clearly (by the lock margin), twice in a row; other peaks don't matter.
    // The region is a prior, not a wall: loudness may still follow an edit, but leaving the
    // region takes more wins in a row.
    const recent = this.#score(this.kAt - WINDOW, thr, { from: this.offset - MAX_EDIT, to: this.offset + MAX_EDIT });
    this.confidence = Math.max(0, recent.best);
    if (recent.voiced < MIN_VOICED || recent.best < LOCK_SCORE) return this.#result();
    const near = Math.abs(recent.bestD - this.offset) <= SAME;
    const weak = this.region !== null && recent.prominence < PROMINENCE;
    if (!near && (weak || recent.best - recent.scoreAt(this.offset) < LOCK_MARGIN)) {
      this.pending = null;
      this.pendingWins = 0;
      return this.#result();
    }
    if (near) {
      this.offset = recent.bestD;
      this.pending = null;
      this.pendingWins = 0;
    } else {
      if (this.pending !== null && Math.abs(this.pending - recent.bestD) <= SAME) this.pendingWins++;
      else { this.pending = recent.bestD; this.pendingWins = 1; }
      const outside = this.region !== null && Math.abs(recent.bestD - this.region) > REGION;
      if (this.pendingWins >= (outside ? SWITCH_WINS_OUTSIDE : SWITCH_WINS)) {
        this.offset = recent.bestD;
        this.pending = null;
        this.pendingWins = 0;
      }
    }
    return this.#result();
  }

  /** Vocal loudness at time t (its 0.1 s frame), or undefined if not heard. */
  level(t) {
    return this.frames.get(Math.round(t * STEP));
  }

  /** Everything heard so far as [t, v] pairs in time order (for the sync report). */
  frameList() {
    return [...this.frames.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k / STEP, v]);
  }

  #result() {
    return {
      offset: this.offset, state: this.state, confidence: this.confidence, heardSec: this.frames.size / STEP,
      region: this.region, anchors: this.anchors.length,
    };
  }
}
