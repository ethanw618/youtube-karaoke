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
 * What phones asked for, applied to the queue, in order:
 *   { op: 'add', id, title, singer }: a song, in its turn (fair) or at the end (fair false);
 *   { op: 'remove', id, singer }: their own song out;
 *   { op: 'later', id, singer }: their own song one place later.
 * A phone can only remove or move a song it added (the same singer name).
 * @returns {{ queue, changed: boolean }}
 */
export function applyPartyOps(queue, ops, { fair = true } = {}) {
  let q = queue;
  for (const o of Array.isArray(ops) ? ops : []) {
    if (!o || !isVideoId(o.id)) continue;
    const singer = cleanSinger(o.singer);
    if (o.op === 'add' && singer) {
      const song = { id: o.id, title: typeof o.title === 'string' ? o.title.slice(0, 200) : '', singer };
      q = fair ? fairInsert(q, song) : (isQueued(q, song.id) || q.length >= MAX_QUEUE ? q : [...q, song]);
      continue;
    }
    const i = q.findIndex((s) => s.id === o.id);
    if (i < 0 || !singer || key(q[i].singer) !== key(singer)) continue;
    if (o.op === 'remove') q = [...q.slice(0, i), ...q.slice(i + 1)];
    else if (o.op === 'later' && i + 1 < q.length) {
      q = [...q];
      [q[i], q[i + 1]] = [q[i + 1], q[i]];
    }
  }
  return { queue: q, changed: q !== queue };
}
