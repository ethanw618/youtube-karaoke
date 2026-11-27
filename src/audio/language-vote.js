// Which language a song is sung in, from Whisper's guess on each chunk of separated vocals.
// One chunk's guess is unreliable for singing (a held note, a few words), so the guesses add up
// over the song, and the language settles once one clearly leads.

const MIN_CHUNKS = 3; // chunks heard before it may settle…
const MIN_MEAN = 0.5; // …with the leader this likely on average…
const LEAD = 2; // …and this many times as likely as the next
const MAX_CHUNKS = 8; // settled on the leader by then, whatever

export class LanguageVote {
  constructor(key = null) {
    this.key = key; // which song (set of chunks) these guesses are for
    this.sums = new Map(); // language → summed probability
    this.n = 0;
    this.settled = null;
  }

  /** @param {Map<string, number>|Object<string, number>} probs one chunk's language probabilities */
  add(probs) {
    if (this.settled) return;
    for (const [lang, p] of probs instanceof Map ? probs : Object.entries(probs)) {
      if (Number.isFinite(p) && p > 0) this.sums.set(lang, (this.sums.get(lang) ?? 0) + p);
    }
    this.n++;
    const [first, second] = this.#ranked();
    if (!first) return;
    const clear = this.n >= MIN_CHUNKS && first[1] / this.n >= MIN_MEAN && first[1] >= LEAD * (second?.[1] ?? 0);
    if (clear || this.n >= MAX_CHUNKS) this.settled = first[0];
  }

  /** The language to transcribe in: settled, else the one leading so far (null before any guess). */
  get best() {
    return this.settled ?? this.#ranked()[0]?.[0] ?? null;
  }

  #ranked() {
    return [...this.sums].sort((a, b) => b[1] - a[1]);
  }
}

/**
 * Language probabilities from the decoder's first step: Whisper's own language detection, which
 * transformers.js skips (with no language given it transcribes as English).
 * @param {Float32Array|number[]} logits the first step's logits over the vocabulary
 * @param {Object<string, number>} langToId '<|en|>' → token id (generation_config.lang_to_id)
 * @returns {Map<string, number>} 'en' → probability, over the languages only
 */
export function languageProbs(logits, langToId) {
  const entries = Object.entries(langToId).map(([tok, id]) => [tok.replace(/^<\|(.*)\|>$/, '$1'), logits[id]]);
  const max = Math.max(...entries.map(([, l]) => l));
  const exps = entries.map(([lang, l]) => [lang, Math.exp(l - max)]);
  const total = exps.reduce((a, [, e]) => a + e, 0);
  return new Map(exps.map(([lang, e]) => [lang, e / total]));
}
