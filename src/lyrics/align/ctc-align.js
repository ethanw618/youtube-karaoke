// CTC forced alignment (Viterbi) of a known token sequence to frame log-probabilities.

/**
 * @param {Float32Array} logp T×V log-probabilities, row-major
 * @param {number} T frames
 * @param {number} V vocabulary size
 * @param {number[]} tokens target token ids (no blanks), blank id 0
 * @param {{ gaps?: Set<number>, starPenalty?: number, free?: boolean }} [opts]
 *   gaps: token indexes that start a unit (plus N for the end); the blank before them may absorb
 *   sounds that aren't in the lyrics at `starPenalty` per frame. free: the audio may start and end
 *   anywhere in the text (at a unit boundary), for a window cut from the middle of a song.
 * @returns {{ spans: Array<[number, number]>, score: number }|null} per token [firstFrame, lastFrame]
 *   ([Infinity, -Infinity] for tokens the path never visits, in free mode)
 */
export function forcedAlign(logp, T, V, tokens, blank = 0, { gaps = null, starPenalty = -Infinity, free = false } = {}) {
  const N = tokens.length;
  const S = 2 * N + 1;
  if (N === 0 || T < 1 || (!free && T < N)) return null;
  if (free && !gaps) throw new Error('free alignment needs unit boundaries (gaps)');
  const label = (s) => (s % 2 === 0 ? blank : tokens[(s - 1) >> 1]);
  // The blank before token k may also absorb sounds that aren't in the lyrics (an ad-lib, backing
  // vocals) when k starts a word (`gaps`), at a cost per frame: a "star" token.
  const bestOther = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    let m = -Infinity;
    for (let v = 0; v < V; v++) if (v !== blank && logp[t * V + v] > m) m = logp[t * V + v];
    bestOther[t] = m;
  }
  // per state: its label, and whether it is a gap blank (may absorb other sounds)
  const lab = new Int32Array(S), star = new Uint8Array(S);
  for (let st = 0; st < S; st++) {
    lab[st] = label(st);
    star[st] = st % 2 === 0 && gaps && gaps.has(st >> 1) ? 1 : 0;
  }
  const emit = (t, st) => {
    const b = logp[t * V + lab[st]];
    return star[st] ? Math.max(b, bestOther[t] + starPenalty) : b;
  };
  let prev = new Float64Array(S).fill(-Infinity);
  let cur = new Float64Array(S);
  const back = new Uint8Array(T * S); // 0 stay, 1 from s−1, 2 from s−2
  // where a path may start and end: the text's ends, or (free) any unit boundary
  const canStart = (st) => (free ? (st % 2 === 0 ? gaps.has(st >> 1) : gaps.has((st - 1) >> 1)) : st <= 1);
  const canEnd = (st) => (free ? (st % 2 === 0 ? gaps.has(st >> 1) : gaps.has(((st - 1) >> 1) + 1)) : st >= S - 2);
  for (let st = 0; st < S; st++) if (canStart(st)) prev[st] = emit(0, st);
  for (let t = 1; t < T; t++) {
    for (let s = 0; s < S; s++) {
      let best = prev[s], from = 0;
      if (s > 0 && prev[s - 1] > best) { best = prev[s - 1]; from = 1; }
      if (s > 1 && s % 2 === 1 && tokens[(s - 1) >> 1] !== tokens[(s - 3) >> 1] && prev[s - 2] > best) { best = prev[s - 2]; from = 2; }
      cur[s] = best + emit(t, s);
      back[t * S + s] = from;
    }
    [prev, cur] = [cur, prev];
  }
  let s = -1;
  for (let st = 0; st < S; st++) if (canEnd(st) && (s < 0 || prev[st] > prev[s])) s = st;
  const score = prev[s];
  if (!Number.isFinite(score)) return null;
  const spans = Array.from({ length: N }, () => [Infinity, -Infinity]);
  for (let t = T - 1; t >= 0; t--) {
    if (s % 2 === 1) {
      const k = (s - 1) >> 1;
      spans[k][0] = Math.min(spans[k][0], t);
      spans[k][1] = Math.max(spans[k][1], t);
    }
    if (t > 0) s -= back[t * S + s];
  }
  return { spans, score };
}

/** log_softmax over each row of T×V logits, in place. */
export function logSoftmax(x, T, V) {
  for (let t = 0; t < T; t++) {
    const o = t * V;
    let m = -Infinity;
    for (let v = 0; v < V; v++) m = Math.max(m, x[o + v]);
    let sum = 0;
    for (let v = 0; v < V; v++) sum += Math.exp(x[o + v] - m);
    const lse = m + Math.log(sum);
    for (let v = 0; v < V; v++) x[o + v] -= lse;
  }
  return x;
}

/**
 * Aligns lyric lines (already romanized into units) and returns per-unit times in seconds.
 * @param {Array<Array<{ from, to, letters }>>} lineUnits
 * @param {Record<string, number>} vocab letter → id
 * @returns {Array<Array<{ from, to, start: number|null, end: number|null }>>|null}
 */
export function alignUnits(logp, T, V, frameSec, lineUnits, vocab, { starPenalty = -Infinity } = {}) {
  const tokens = [], owner = [], gaps = new Set();
  lineUnits.forEach((units, li) => units.forEach((u, ui) => {
    let first = true;
    for (const ch of u.letters) {
      if (vocab[ch] === undefined) continue;
      if (first) { gaps.add(tokens.length); first = false; } // a gap may precede each unit
      tokens.push(vocab[ch]); owner.push([li, ui]);
    }
  }));
  gaps.add(tokens.length); // and follow the last one
  const res = forcedAlign(logp, T, V, tokens, 0, { gaps, starPenalty });
  if (!res) return null;
  const out = lineUnits.map((units) => units.map((u) => ({ from: u.from, to: u.to, start: null, end: null })));
  res.spans.forEach(([a, b], k) => {
    const [li, ui] = owner[k];
    const o = out[li][ui];
    o.start = o.start === null ? a * frameSec : Math.min(o.start, a * frameSec);
    o.end = o.end === null ? (b + 1) * frameSec : Math.max(o.end, (b + 1) * frameSec);
  });
  return out;
}
