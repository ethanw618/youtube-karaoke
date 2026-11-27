// The phone queue's room: what phones may ask and see, whichever way they reach it. The local
// server (party/server-core.mjs, over HTTP) and the extension itself (src/offscreen/party-host.js,
// over WebRTC through the relay in relay/) both keep one. Phones prove they hold the room's secret
// (the k in the QR code's link); the karaoke tab collects their requests (hostSync) and decides.

import { parseVideoLink, QUEUE_OPS, CONTROL_OPS } from './party.js';
import { cleanSinger, isVideoId, normalizeQueue } from './queue.js';

const HOST_SEEN_MS = 10000; // the karaoke tab counts as connected this long after its last sync
const MAX_INBOX = 200;
const RATE = { windowMs: 60000, max: 30 }; // requests per phone per minute
const RATE_SWEEP_AT = 256; // phones remembered before the quiet ones are dropped

/** Equal strings, compared in time that doesn't depend on where they differ. */
export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class PartyRoom {
  /**
   * @param {{ secret: string, videoTitle?: (id: string) => Promise<string>,
   *   search?: (q: string) => Promise<object[]>, now?: () => number }} o
   *   videoTitle: a pasted video's title (YouTube oEmbed); search: YouTube's results
   */
  constructor({ secret, videoTitle = async () => '', search = async () => [], now = () => Date.now() }) {
    this.secret = secret;
    this.videoTitle = videoTitle;
    this.searchYouTube = search;
    this.now = now;
    this.state = {
      inbox: [], // requests from phones, not yet collected by the karaoke tab
      queue: [], // the queue as the karaoke tab last said (it decides)
      now: null, // the song on screen: { id, title, singer? }
      shuffle: false, // the karaoke tab plays the queue in random order
      paused: false, // the song on screen is paused
      hostSeen: 0,
    };
    this.hits = new Map(); // phone → times of recent requests
  }

  checkSecret(k) {
    return sameSecret(k, this.secret);
  }

  /** Whether this phone (its address, or its connection) has asked too often this minute. */
  limited(peer) {
    const now = this.now();
    // phones that have gone quiet are forgotten, so the table only holds the last minute's
    if (this.hits.size > RATE_SWEEP_AT) {
      for (const [k, ts] of this.hits) if (!ts.length || now - ts[ts.length - 1] >= RATE.windowMs) this.hits.delete(k);
    }
    const recent = (this.hits.get(peer) || []).filter((t) => now - t < RATE.windowMs);
    recent.push(now);
    this.hits.set(peer, recent.slice(-(RATE.max + 1)));
    return recent.length > RATE.max;
  }

  /** Phones: what's queued and on screen, and their requests the karaoke tab hasn't picked up. */
  phoneState() {
    const s = this.state;
    return {
      queue: s.queue,
      now: s.now,
      connected: this.now() - s.hostSeen < HOST_SEEN_MS,
      shuffle: s.shuffle,
      paused: s.paused,
      waiting: s.inbox.filter((o) => o.op === 'add').map(({ id, title, singer }) => ({ id, title, singer })),
    };
  }

  /** YouTube's results for a phone's search. @returns {Promise<{ status, body }>} */
  async search(q, peer) {
    if (this.limited(peer)) return { status: 429, body: { error: 'Too many requests: wait a minute' } };
    return { status: 200, body: { results: await this.searchYouTube(String(q || '').slice(0, 100)) } };
  }

  /**
   * A phone's request: add a song, change the queue, or a playback control.
   * @returns {Promise<{ status: number, body: object }>}
   */
  async request(body, peer) {
    const s = this.state;
    const fail = (status, error) => ({ status, body: { error } });
    if (this.limited(peer)) return fail(429, 'Too many requests: wait a minute');
    if (!body || typeof body !== 'object') return fail(400, 'Bad request');
    const singer = cleanSinger(body.singer);
    const op = body.op;
    if (op === 'add') {
      if (!singer) return fail(400, 'Type your name first');
      const id = parseVideoLink(body.link);
      if (!id) return fail(400, "That isn't a YouTube video link");
      if (s.queue.some((x) => x.id === id) || s.inbox.some((o) => o.op === 'add' && o.id === id)) {
        return fail(409, 'That song is already in the queue');
      }
      if (s.inbox.length >= MAX_INBOX) return fail(503, 'The queue is busy: try again soon');
      // the title from the phone's search results, else looked up
      const title = (typeof body.title === 'string' && body.title.trim().slice(0, 200)) || await this.videoTitle(id);
      s.inbox.push({ op, id, title, singer, at: this.now() });
      return { status: 200, body: { ok: true, id, title } };
    }
    if (s.inbox.length >= MAX_INBOX) return fail(503, 'The queue is busy: try again soon');
    if (QUEUE_OPS.includes(op) && isVideoId(body.id)) {
      // a song still waiting to be picked up just goes; a queued one is the karaoke tab's to change
      const waiting = s.inbox.findIndex((o) => o.op === 'add' && o.id === body.id);
      if (op === 'remove' && waiting >= 0) s.inbox.splice(waiting, 1);
      else s.inbox.push({ op, id: body.id, singer, at: this.now() });
      return { status: 200, body: { ok: true } };
    }
    if (CONTROL_OPS.includes(op)) {
      s.inbox.push({ op, nowId: isVideoId(body.nowId) ? body.nowId : null, on: body.on === true, singer, at: this.now() });
      if (op === 'pause' || op === 'play') s.paused = op === 'pause'; // shown at once; the tab's next sync says for sure
      if (op === 'shuffle') s.shuffle = body.on === true;
      return { status: 200, body: { ok: true } };
    }
    return fail(400, 'Bad request');
  }

  /** The karaoke tab, every 2 s: its queue and song in, the phones' requests out. @returns ops */
  hostSync(body) {
    const s = this.state;
    s.queue = normalizeQueue(body?.queue);
    const n = body?.now;
    s.now = n && isVideoId(n.id)
      ? { id: n.id, title: typeof n.title === 'string' ? n.title.slice(0, 200) : '', singer: cleanSinger(n.singer) || undefined }
      : null;
    s.shuffle = body?.shuffle === true;
    s.paused = body?.paused === true;
    s.hostSeen = this.now();
    const ops = s.inbox.splice(0);
    // the tab said how things were before it saw these: what phones just asked for shows meanwhile
    for (const o of ops) {
      if (o.op === 'pause' || o.op === 'play') s.paused = o.op === 'pause';
      if (o.op === 'shuffle') s.shuffle = o.on;
    }
    return ops;
  }
}

/** A video's title from YouTube's oEmbed ('' if it can't be had in a few seconds). */
export async function oembedTitle(id, fetchFn = fetch) {
  if (!isVideoId(id)) return '';
  try {
    const r = await fetchFn(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
      { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return '';
    const j = await r.json();
    return typeof j.title === 'string' ? j.title.slice(0, 200) : '';
  } catch {
    return '';
  }
}
