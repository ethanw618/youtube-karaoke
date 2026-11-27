// The phone queue (party/server.mjs): people in the room scan a QR code, type their name and paste
// a YouTube link; the karaoke tab picks up what they asked for and changes the song queue. Pure
// functions here, shared by the companion server and the extension (tested in Node).

import { isVideoId, isQueued, cleanSinger, MAX_QUEUE } from './queue.js';

export const PARTY_PORT = 8790;

/**
 * The video a pasted link (or bare id) plays: youtube.com/watch?v=, youtu.be/, /shorts/, /live/,
 * /embed/, m. and music. links, with or without https://. null if it isn't one.
 */
export function parseVideoLink(text) {
  const s = typeof text === 'string' ? text.trim() : '';
  if (isVideoId(s)) return s;
  // a link may come inside shared text ("Watch this! https://youtu.be/…")
  const m = s.match(/(?:https?:\/\/)?(?:[\w-]+\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/\S*/i);
  if (!m) return null;
  let u;
  try { u = new URL(/^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else {
    const p = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/);
    if (p) id = p[1];
  }
  return isVideoId(id) ? id : null;
}

const key = (singer) => cleanSinger(singer).toLowerCase();

/**
 * Where a phone's song goes, taking turns: after every singer's song in the same round as it (a
 * singer's first song is their round 0, the next round 1, …). Songs without a singer (queued on the
 * karaoke screen itself) count as one singer of their own. @returns the new queue
 */
export function fairInsert(queue, song) {
  if (!song || !isVideoId(song.id) || isQueued(queue, song.id) || queue.length >= MAX_QUEUE) return queue;
  const counts = new Map();
  const rounds = queue.map((s) => {
    const k = key(s.singer);
    const r = counts.get(k) ?? 0;
    counts.set(k, r + 1);
    return r;
  });
  const mine = counts.get(key(song.singer)) ?? 0;
  let at = 0;
  rounds.forEach((r, i) => { if (r <= mine) at = i + 1; });
  return [...queue.slice(0, at), song, ...queue.slice(at)];
}

/**
 * What phones asked for, applied to the queue, in order (anyone in the room can change it, as on
 * the karaoke screen; the room's secret keeps everyone else out):
 *   { op: 'add', id, title, singer }: a song, in its turn (fair) or at the end (fair false);
 *   { op: 'remove', id }: a song out;
 *   { op: 'top', id }: a song next; { op: 'up' | 'down', id }: one place earlier or later.
 * The playback controls ('next', 'pause', 'play', 'shuffle': partyControls) are left out.
 * @returns {{ queue, changed: boolean }}
 */
export function applyPartyOps(queue, ops, { fair = true } = {}) {
  let q = queue;
  for (const o of Array.isArray(ops) ? ops : []) {
    if (!o || !isVideoId(o.id)) continue;
    if (o.op === 'add') {
      const singer = cleanSinger(o.singer);
      if (!singer) continue;
      const song = { id: o.id, title: typeof o.title === 'string' ? o.title.slice(0, 200) : '', singer };
      q = fair ? fairInsert(q, song) : (isQueued(q, song.id) || q.length >= MAX_QUEUE ? q : [...q, song]);
      continue;
    }
    const i = q.findIndex((s) => s.id === o.id);
    if (i < 0) continue;
    const j = o.op === 'top' ? 0 : o.op === 'up' ? i - 1 : o.op === 'down' || o.op === 'later' ? i + 1 : null;
    if (o.op === 'remove') q = [...q.slice(0, i), ...q.slice(i + 1)];
    else if (j !== null && j >= 0 && j < q.length && j !== i) {
      q = [...q];
      const [song] = q.splice(i, 1);
      q.splice(j, 0, song);
    }
  }
  return { queue: q, changed: q !== queue };
}

export const QUEUE_OPS = ['add', 'remove', 'top', 'up', 'down', 'later'];
export const CONTROL_OPS = ['next', 'pause', 'play', 'shuffle'];

/**
 * The playback controls phones asked for, for the karaoke tab, latest last:
 *   { op: 'next', nowId }: skip the song on screen (only if it's still nowId: two phones pressing
 *   at once skip one song); { op: 'pause' | 'play' }; { op: 'shuffle', on }: random order.
 */
export function partyControls(ops) {
  return (Array.isArray(ops) ? ops : []).filter((o) => o && CONTROL_OPS.includes(o.op))
    .map((o) => (o.op === 'next' ? { op: 'next', nowId: isVideoId(o.nowId) ? o.nowId : null }
      : o.op === 'shuffle' ? { op: 'shuffle', on: o.on === true } : { op: o.op }));
}
