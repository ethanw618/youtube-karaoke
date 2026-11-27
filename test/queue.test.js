import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeQueue, addSong, removeSong, moveSong, takeNext, isQueued, isVideoId, wantStandby, standbyStep,
  MAX_QUEUE, STANDBY_LEAD_SEC, STANDBY_AFTER_SEC,
} from '../src/shared/queue.js';

const A = { id: 'aaaaaaaaaaa', title: 'Made-up Song A' };
const B = { id: 'bbbbbbbbbbb', title: 'Made-up Song B' };
const C = { id: 'ccccccccc-_', title: 'Made-up Song C' };
const ids = (q) => q.map((s) => s.id);

test('isVideoId: 11 characters of letters, digits, - and _', () => {
  assert.equal(isVideoId('dQw-4_9WgXc'), true);
  assert.equal(isVideoId('short'), false);
  assert.equal(isVideoId('has space!!'), false);
  assert.equal(isVideoId(null), false);
});

test('normalizeQueue keeps valid songs once, in order', () => {
  assert.deepEqual(normalizeQueue(undefined), []);
  assert.deepEqual(normalizeQueue({}), []);
  const q = normalizeQueue([A, { id: 'bad' }, null, B, { ...A, title: 'again' }, { id: C.id }]);
  assert.deepEqual(ids(q), [A.id, B.id, C.id]);
  assert.equal(q[0].title, A.title);
  assert.equal(q[2].title, '');
});

test('normalizeQueue caps the queue', () => {
  const many = Array.from({ length: MAX_QUEUE + 5 }, (_, i) => ({ id: `v${String(i).padStart(10, '0')}` }));
  assert.equal(normalizeQueue(many).length, MAX_QUEUE);
});

test('addSong appends; a song already queued stays put', () => {
  let q = addSong([], A);
  q = addSong(q, B);
  assert.deepEqual(ids(q), [A.id, B.id]);
  const again = addSong(q, { ...A, title: 'x' });
  assert.equal(again, q);
  assert.equal(addSong(q, { id: 'nope' }), q);
  assert.equal(isQueued(q, B.id), true);
  assert.equal(isQueued(q, C.id), false);
});

test('addSong does not mutate the queue it was given', () => {
  const q = [A];
  addSong(q, B);
  assert.deepEqual(ids(q), [A.id]);
});

test('removeSong', () => {
  assert.deepEqual(ids(removeSong([A, B, C], B.id)), [A.id, C.id]);
  assert.deepEqual(ids(removeSong([A], C.id)), [A.id]);
});

test('moveSong up and down, ends stay put', () => {
  const q = [A, B, C];
  assert.deepEqual(ids(moveSong(q, C.id, -1)), [A.id, C.id, B.id]);
  assert.deepEqual(ids(moveSong(q, A.id, 1)), [B.id, A.id, C.id]);
  assert.equal(moveSong(q, A.id, -1), q);
  assert.equal(moveSong(q, C.id, 1), q);
  assert.equal(moveSong(q, 'zzzzzzzzzzz', 1), q);
  assert.deepEqual(ids(q), [A.id, B.id, C.id]);
});

test('takeNext', () => {
  assert.deepEqual(takeNext([A, B]), { next: A, rest: [B] });
  assert.deepEqual(takeNext([]), { next: null, rest: [] });
});

test('wantStandby: once the song has played a little (or in its last STANDBY_LEAD_SEC), AI running', () => {
  const base = { nextId: B.id, currentId: A.id, aiRunning: true, duration: 240 };
  assert.equal(wantStandby({ ...base, t: STANDBY_AFTER_SEC - 1 }), false);
  assert.equal(wantStandby({ ...base, t: STANDBY_AFTER_SEC + 1 }), true);
  assert.equal(wantStandby({ ...base, t: 5, duration: 60 }), true); // a short song: near its end already
  assert.equal(wantStandby({ ...base, t: 239, aiRunning: false }), false);
  assert.equal(wantStandby({ ...base, t: 239, nextId: null }), false);
  assert.equal(wantStandby({ ...base, t: 239, nextId: A.id }), false); // the same video again
  assert.equal(wantStandby({ ...base, t: 239, duration: Infinity }), false); // a live stream
});

test('standbyStep: waits through loading and ads, then holds paused at the start', () => {
  const v = (o) => ({ readyState: 4, t: 0, paused: true, duration: 200, ad: false, ...o });
  assert.deepEqual(standbyStep(null), { ready: false, action: null });
  assert.deepEqual(standbyStep(v({ readyState: 0 })), { ready: false, action: null });
  assert.deepEqual(standbyStep(v({ ad: true, paused: false })), { ready: false, action: null });
  assert.deepEqual(standbyStep(v({ paused: false, t: 1.2 })), { ready: false, action: 'pause' });
  assert.deepEqual(standbyStep(v({ t: 1.2 })), { ready: false, action: 'rewind' });
  assert.deepEqual(standbyStep(v({ t: 0.1 })), { ready: true, action: null });
  assert.deepEqual(standbyStep(v({ duration: NaN })), { ready: false, action: null });
});

test('sidebar links: the video each plays (a music video links with its radio list)', async () => {
  const { sidebarVideoId } = await import('../src/content/queue-thumbs.js');
  assert.equal(sidebarVideoId('/watch?v=abcdefghijk'), 'abcdefghijk');
  assert.equal(sidebarVideoId('/watch?v=abcdefghijk&pp=xyz'), 'abcdefghijk');
  assert.equal(sidebarVideoId('/watch?v=abcdefghijk&list=RDabcdefghijk&start_radio=1'), 'abcdefghijk');
  assert.equal(sidebarVideoId('/shorts/abcdefghijk'), null);
  assert.equal(sidebarVideoId('/watch?v=short'), null);
});

test('play next: a song to the front, added there if it isn\'t queued', async () => {
  const { playNextSong, pickRandomNext } = await import('../src/shared/queue.js');
  const q = [{ id: 'aaaaaaaaaaa', title: 'A' }, { id: 'bbbbbbbbbbb', title: 'B' }, { id: 'ccccccccccc', title: 'C' }];
  assert.deepEqual(playNextSong(q, { id: 'ccccccccccc' }).map((s) => s.title), ['C', 'A', 'B']);
  assert.equal(playNextSong(q, { id: 'aaaaaaaaaaa' }), q);
  assert.deepEqual(playNextSong(q, { id: 'ddddddddddd', title: 'D' }).map((s) => s.title), ['D', 'A', 'B', 'C']);
  // random order: the song picked goes first, the rest keep their order
  assert.deepEqual(pickRandomNext(q, () => 0.99).map((s) => s.title), ['C', 'A', 'B']);
  assert.deepEqual(pickRandomNext(q, () => 0.4).map((s) => s.title), ['B', 'A', 'C']);
  assert.equal(pickRandomNext(q, () => 0), q);
  assert.equal(pickRandomNext(q.slice(0, 1), () => 0.9).length, 1);
});
