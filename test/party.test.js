import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { parseVideoLink, fairInsert, applyPartyOps } from '../src/shared/party.js';
import { normalizeQueue, cleanSinger } from '../src/shared/queue.js';
import { qrEncode } from '../src/shared/qr.js';

const ID = (c) => c.repeat(11); // made-up video ids: 'aaaaaaaaaaa', …
const S = (c, singer) => ({ id: ID(c), title: `Made-up song ${c}`, ...(singer ? { singer } : {}) });

test('pasted links: every YouTube form, inside shared text too', () => {
  const id = 'abcDEF123_-';
  for (const link of [
    id, `https://www.youtube.com/watch?v=${id}`, `youtube.com/watch?v=${id}&t=30s`, `https://youtu.be/${id}?si=xyz`,
    `https://m.youtube.com/watch?v=${id}`, `https://music.youtube.com/watch?v=${id}&list=RDAMVM${id}`,
    `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/live/${id}?feature=share`,
    `Sing this one! https://youtu.be/${id} 🎤`,
  ]) assert.equal(parseVideoLink(link), id, link);
  for (const bad of ['', 'hello', 'https://example.com/watch?v=abcDEF123_-', 'https://www.youtube.com/@someone', null]) {
    assert.equal(parseVideoLink(bad), null, String(bad));
  }
});

test('singer names are tidied and kept with the song', () => {
  assert.equal(cleanSinger('  Ann \n  Lee '), 'Ann Lee');
  assert.equal(cleanSinger('x'.repeat(50)).length, 30);
  assert.deepEqual(normalizeQueue([{ id: ID('a'), title: 't', singer: ' Ann ' }, { id: ID('b'), title: 'u' }]),
    [{ id: ID('a'), title: 't', singer: 'Ann' }, { id: ID('b'), title: 'u' }]);
});

test('phone songs take turns between singers', () => {
  let q = [];
  for (const [c, who] of [['a', 'Ann'], ['b', 'Ann'], ['c', 'Ann'], ['d', 'Ben'], ['e', 'Cat'], ['f', 'Ben']]) q = fairInsert(q, S(c, who));
  // Ann's three came first, then Ben and Cat each get a turn before Ann's second
  assert.deepEqual(q.map((s) => s.singer), ['Ann', 'Ben', 'Cat', 'Ann', 'Ben', 'Ann']);
  assert.equal(fairInsert(q, S('a', 'Dan')), q); // already queued
});

test('songs queued on the karaoke screen count as one singer of their own', () => {
  const q = fairInsert([S('a'), S('b')], S('c', 'Ann'));
  assert.deepEqual(q.map((s) => s.id), [ID('a'), ID('c'), ID('b')]);
});

test('phones remove or move only their own songs', () => {
  const q = [S('a', 'Ann'), S('b', 'Ben'), S('c', 'Ann')];
  assert.equal(applyPartyOps(q, [{ op: 'remove', id: ID('b'), singer: 'Ann' }]).changed, false);
  assert.deepEqual(applyPartyOps(q, [{ op: 'remove', id: ID('b'), singer: 'ben' }]).queue.map((s) => s.id), [ID('a'), ID('c')]);
  assert.deepEqual(applyPartyOps(q, [{ op: 'later', id: ID('a'), singer: 'Ann' }]).queue.map((s) => s.id), [ID('b'), ID('a'), ID('c')]);
  const added = applyPartyOps(q, [{ op: 'add', id: ID('d'), title: 'Made-up', singer: 'Ben' }, { op: 'add', id: ID('e'), singer: '' }]);
  assert.deepEqual(added.queue.map((s) => s.id), [ID('a'), ID('b'), ID('c'), ID('d')]); // a nameless request is dropped
});

test('QR codes: the size the text needs, and the fixed patterns in place', () => {
  const small = qrEncode('http://192.168.1.23:8790/?k=AbCdEfGhIjKl');
  assert.equal(small.size, 29); // version 3
  const m = small.modules;
  // finder pattern corners: dark ring, light ring, dark centre
  for (const [x, y] of [[0, 0], [small.size - 7, 0], [0, small.size - 7]]) {
    assert.equal(m[y][x], true); assert.equal(m[y + 1][x + 1], false); assert.equal(m[y + 3][x + 3], true);
  }
  for (let i = 8; i < small.size - 8; i++) assert.equal(m[6][i], i % 2 === 0); // timing
  assert.equal(m[small.size - 8][8], true); // the dark module
  assert.equal(qrEncode('x'.repeat(300)).size, 13 * 4 + 17);
  assert.throws(() => qrEncode('x'.repeat(3000)));
});

/** The companion server on a spare port: its join link's secret from what it prints. */
async function startServer() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['party/server.mjs', '--port', String(port), '--host', '127.0.0.1', '--no-titles'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const k = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 5000);
    p.stdout.on('data', (d) => { out += d; const m = out.match(/\?k=([\w-]+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
    p.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  return { p, base: `http://127.0.0.1:${port}`, k };
}

test('companion server: phones ask, the karaoke tab collects; strangers are refused', async () => {
  const { p, base, k } = await startServer();
  try {
    const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const host = (body, headers = { 'X-Karaoke-Host': '1' }) => post('/host/sync', body, headers);

    assert.equal((await fetch(`${base}/api/state?k=wrong`)).status, 403);
    assert.equal((await post(`/api/request?k=${k}`, { op: 'add', link: 'https://youtu.be/aaaaaaaaaaa', singer: '' })).status, 400);
    assert.equal((await post(`/api/request?k=${k}`, { op: 'add', link: 'not a link', singer: 'Ann' })).status, 400);
    const ok = await post(`/api/request?k=${k}`, { op: 'add', link: 'https://youtu.be/aaaaaaaaaaa', singer: 'Ann' });
    assert.equal(ok.status, 200);
    assert.equal((await post(`/api/request?k=${k}`, { op: 'add', link: 'aaaaaaaaaaa', singer: 'Ben' })).status, 409);

    let st = await (await fetch(`${base}/api/state?k=${k}`)).json();
    assert.equal(st.connected, false);
    assert.deepEqual(st.waiting.map((s) => s.id), ['aaaaaaaaaaa']);

    // only the extension's request is answered: not without its header, not from a web page
    assert.equal((await host({ queue: [] }, {})).status, 403);
    assert.equal((await host({ queue: [] }, { 'X-Karaoke-Host': '1', Origin: 'https://example.com' })).status, 403);
    const r = await (await host({ queue: [S('b', 'Ben')], now: { id: ID('c'), title: 'Made-up', singer: 'Cat' } },
      { 'X-Karaoke-Host': '1', Origin: 'chrome-extension://abc' })).json();
    assert.ok(r.joinUrl.endsWith(`?k=${k}`));
    assert.deepEqual(r.ops.map((o) => [o.op, o.id, o.singer]), [['add', 'aaaaaaaaaaa', 'Ann']]);
    assert.deepEqual((await (await host({ queue: [] })).json()).ops, []); // collected once

    st = await (await fetch(`${base}/api/state?k=${k}`)).json();
    assert.equal(st.connected, true);
    assert.equal(st.now, null);
    const page = await fetch(`${base}/`);
    assert.match(await page.text(), /Karaoke queue/);
  } finally {
    p.kill();
  }
});

test('YouTube search: the plain videos from a results page, no live streams', async () => {
  const { searchResults } = await import('../party/youtube-search.mjs');
  const vr = (id, title, length) => ({ videoRenderer: { videoId: id, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: 'A Channel' }] }, ...(length ? { lengthText: { simpleText: length } } : {}) } });
  const data = { contents: { sections: [
    { itemSectionRenderer: { contents: [vr('aaaaaaaaaaa', 'Made-up Song', '3:45'), { shortsLockupViewModel: { id: 'x' } }, vr('bbbbbbbbbbb', 'Made-up Live', null)] } },
    { itemSectionRenderer: { contents: [vr('ccccccccccc', 'Another Made-up Song', '4:10'), vr('aaaaaaaaaaa', 'Made-up Song', '3:45')] } },
  ] } };
  assert.deepEqual(searchResults(data), [
    { id: 'aaaaaaaaaaa', title: 'Made-up Song', channel: 'A Channel', length: '3:45' },
    { id: 'ccccccccccc', title: 'Another Made-up Song', channel: 'A Channel', length: '4:10' },
  ]);
});
