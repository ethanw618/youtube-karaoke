import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RelayRoom, MAX_PHONES } from '../relay/room.js';
import { PartyRoom, sameSecret } from '../src/shared/party-room.js';

const TOKEN = 'host-token-0123456789';
const sig = (data, to) => JSON.stringify({ type: 'signal', data, ...(to ? { to } : {}) });

test('relay: introduces phones and the host, passing only their signals along', () => {
  const r = new RelayRoom();
  const early = r.connect('phone');
  assert.deepEqual(early.sends, [{ to: 'p1', msg: { type: 'hello', peer: 'p1', host: false } }]);
  assert.deepEqual(r.message('p1', sig({ sdp: 'x' })), []); // no host yet: nowhere to go

  const host = r.connect('host', TOKEN);
  assert.deepEqual(host.sends, [{ to: 'p1', msg: { type: 'host', online: true } }]);
  const late = r.connect('phone');
  assert.deepEqual(late.sends.map((s) => s.to), ['p2', 'host']);

  assert.deepEqual(r.message('p2', sig({ sdp: 'offer' })), [{ to: 'host', msg: { type: 'signal', from: 'p2', data: { sdp: 'offer' } } }]);
  assert.deepEqual(r.message('host', sig({ sdp: 'answer' }, 'p2')), [{ to: 'p2', msg: { type: 'signal', data: { sdp: 'answer' } } }]);
  // a phone can only reach the host; the host only phones in the room; nothing but signals
  assert.deepEqual(r.message('p2', JSON.stringify({ type: 'signal', to: 'p1', data: 1 })).map((s) => s.to), ['host']);
  assert.deepEqual(r.message('host', sig(1, 'p9')), []);
  assert.deepEqual(r.message('p1', JSON.stringify({ type: 'join' })), []);
  assert.deepEqual(r.message('p1', 'not json'), []);
  assert.deepEqual(r.message('p1', sig('x'.repeat(20000))), []);

  assert.deepEqual(r.close('p1'), [{ to: 'host', msg: { type: 'leave', peer: 'p1' } }]);
  assert.deepEqual(r.close('host'), [{ to: 'p2', msg: { type: 'host', online: false } }]);
});

test("relay: only the room's first host may be its host again", () => {
  const r = new RelayRoom();
  assert.equal(r.connect('host', 'short').ok, false);
  assert.equal(r.connect('host', TOKEN).ok, true);
  assert.equal(r.connect('host', 'another-token-0123456789').ok, false);
  r.close('host');
  assert.equal(r.connect('host', TOKEN).ok, true); // its service worker restarted
  const again = new RelayRoom(r.save()); // the room slept
  assert.equal(again.connect('host', 'another-token-0123456789').ok, false);
  assert.equal(r.connect('nobody').ok, false);
});

test('relay: a room holds at most MAX_PHONES phones', () => {
  const r = new RelayRoom();
  for (let i = 0; i < MAX_PHONES; i++) assert.equal(r.connect('phone').ok, true);
  assert.equal(r.connect('phone').ok, false);
});

test("phones' room: the secret, compared in full", async () => {
  assert.equal(sameSecret('abcdefghijkl', 'abcdefghijkl'), true);
  assert.equal(sameSecret('abcdefghijkl', 'abcdefghijkm'), false);
  assert.equal(sameSecret('abc', 'abcdefghijkl'), false);
  assert.equal(sameSecret(undefined, 'abc'), false);
  const room = new PartyRoom({ secret: 'abcdefghijkl', now: () => 1000 });
  const r = await room.request({ op: 'add', link: 'https://youtu.be/aaaaaaaaaaa', singer: 'Ann', title: 'Made-up' }, 'p1');
  assert.equal(r.status, 200);
  assert.deepEqual(room.hostSync({ queue: [] }).map((o) => [o.op, o.id, o.singer]), [['add', 'aaaaaaaaaaa', 'Ann']]);
  assert.equal(room.phoneState().connected, true);
});
