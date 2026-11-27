// A short timeline of how AI lyrics timing got going for this video, for the sync report: when
// its model was ready, when its first output arrived, when each line was first timed, when the
// Cantonese/Mandarin race was decided, and when its timing was first shown. Times are video time.

const r2 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 100) / 100 : x);

export class AiEvents {
  constructor(max = 100) {
    this.max = max;
    this.events = [];
    this.seen = new Set();
  }

  /** @param {number|null} t video time @param {string} kind @param {...(string|number|null)} detail */
  add(t, kind, ...detail) {
    if (this.events.length < this.max) this.events.push([r2(t), kind, ...detail.map(r2)]);
  }

  /** Adds the event only the first time `key` is seen. */
  once(key, t, kind, ...detail) {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.add(t, kind, ...detail);
  }

  list() {
    return this.events.map((e) => [...e]);
  }

  clear() {
    this.events = [];
    this.seen.clear();
  }
}
