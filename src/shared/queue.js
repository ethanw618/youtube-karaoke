// The song queue: the songs to sing next, in order, kept in chrome.storage.local under QUEUE_KEY so
// every YouTube tab can add to it. Pure functions here (tested in Node); storage in content/queue-store.js.
//
// A song: { id: YouTube video id, title: the video's title when it was added, singer?: who picked it
// on their phone (party/: the phone queue) }.

export const QUEUE_KEY = 'queue';
export const MAX_QUEUE = 100;

const VIDEO_ID = /^[\w-]{11}$/;
export const isVideoId = (id) => typeof id === 'string' && VIDEO_ID.test(id);

/** A stored queue as it should be: valid songs only, each once, at most MAX_QUEUE. */
export function normalizeQueue(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const s of raw) {
    if (!s || !isVideoId(s.id) || seen.has(s.id)) continue;
    seen.add(s.id);
    const song = { id: s.id, title: typeof s.title === 'string' ? s.title : '' };
    const singer = cleanSinger(s.singer);
    if (singer) song.singer = singer;
    out.push(song);
    if (out.length === MAX_QUEUE) break;
  }
  return out;
}

export const isQueued = (queue, id) => queue.some((s) => s.id === id);

export const MAX_SINGER = 30;
/** A singer's name as shown: trimmed, spaces closed up, at most MAX_SINGER characters; '' if none. */
export function cleanSinger(name) {
  if (typeof name !== 'string') return '';
  return [...name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()].slice(0, MAX_SINGER).join('');
}

/** Adds a song at the end (a song already queued stays where it is). */
export function addSong(queue, song) {
  if (!song || !isVideoId(song.id) || isQueued(queue, song.id) || queue.length >= MAX_QUEUE) return queue;
  return [...queue, { id: song.id, title: song.title || '' }];
}

export const removeSong = (queue, id) => queue.filter((s) => s.id !== id);

/** Plays a song next: to the front of the queue (added there if it isn't queued). */
export function playNextSong(queue, song) {
  if (!song || !isVideoId(song.id)) return queue;
  const i = queue.findIndex((s) => s.id === song.id);
  if (i === 0) return queue;
  if (i > 0) return [queue[i], ...queue.slice(0, i), ...queue.slice(i + 1)];
  if (queue.length >= MAX_QUEUE) return queue;
  return [{ id: song.id, title: song.title || '' }, ...queue];
}

/** Random order: a song picked at random to play next (to the front). @param {() => number} [random] */
export function pickRandomNext(queue, random = Math.random) {
  if (queue.length < 2) return queue;
  const i = Math.min(queue.length - 1, Math.floor(random() * queue.length));
  return i === 0 ? queue : playNextSong(queue, queue[i]);
}

/** Moves a song up (delta −1) or down (+1) the queue; out of range leaves it where it is. */
export function moveSong(queue, id, delta) {
  const i = queue.findIndex((s) => s.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= queue.length || j === i) return queue;
  const out = [...queue];
  const [song] = out.splice(i, 1);
  out.splice(j, 0, song);
  return out;
}

/** The next song and the queue without it. */
export function takeNext(queue) {
  return { next: queue[0] ?? null, rest: queue.slice(1) };
}

/**
 * The next song's hidden copy loads this long (s) before the current song ends: early enough to
 * load and sit through its ad, so that in the current song's last L seconds (when the current
 * hidden copy has already finished) it can feed the AI and the next song starts with no countdown.
 */
export const STANDBY_LEAD_SEC = 90;
/**
 * …and it loads once this one has played this long (s), so that skipping to it mid-song doesn't
 * wait for YouTube to load it and play its ad either (not at once: the current song's own start,
 * and its AI warming up, come first).
 */
export const STANDBY_AFTER_SEC = 10;

/** Whether to load the next song's hidden copy now. */
export function wantStandby({ nextId, currentId, aiRunning, t, duration }) {
  if (!nextId || nextId === currentId || !aiRunning) return false;
  if (!Number.isFinite(duration) || duration <= 0) return false; // live streams never end
  return t >= STANDBY_AFTER_SEC || duration - t <= STANDBY_LEAD_SEC;
}

const REWIND_SLACK = 0.3; // s: "at the start"

/**
 * What the next song's hidden copy should do before it feeds the AI: stay muted, sit through its
 * ad, then wait paused at the start. → { ready, action: 'pause' | 'rewind' | null }
 * @param {{ readyState: number, t: number, paused: boolean, duration: number, ad: boolean }} v
 */
export function standbyStep(v) {
  if (!v || v.readyState < 1 || v.ad || !Number.isFinite(v.duration) || !(v.duration > 0)) {
    return { ready: false, action: null }; // loading, or its ad is playing (muted): let it finish
  }
  if (!v.paused) return { ready: false, action: 'pause' };
  if (v.t > REWIND_SLACK) return { ready: false, action: 'rewind' };
  return { ready: true, action: null };
}
