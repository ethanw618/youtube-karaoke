import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { encodeNative, NativeReader } from '../party/native-messaging.mjs';
import { idsForFolder, hostManifest, browsers, HOST_NAME } from '../party/install.mjs';
import { roomSecret } from '../party/room.mjs';

const ID = 'abcdefghijklmnopabcdefghijklmnop';

test('native messaging: length-prefixed JSON, split or joined however stdin delivers it', () => {
  const got = [];
  const r = new NativeReader((m) => got.push(m));
  const both = Buffer.concat([encodeNative({ type: 'stop' }), encodeNative({ n: '卡拉OK' })]);
  for (let i = 0; i < both.length; i += 3) r.push(both.subarray(i, i + 3));
  assert.deepEqual(got, [{ type: 'stop' }, { n: '卡拉OK' }]);
  assert.equal(encodeNative({}).readUInt32LE(0), 2);
});

test('installer: finds the extension loaded from this folder in a profile', () => {
  const prefs = { extensions: { settings: {
    [ID]: { path: '/Users/x/karaoke', location: 4 },
    bcdefghijklmnopabcdefghijklmnopa: { path: '/Users/x/other' },
    notanid: { path: '/Users/x/karaoke' },
  } } };
  assert.deepEqual(idsForFolder(prefs, '/Users/x/karaoke'), [ID]);
  assert.deepEqual(idsForFolder({}, '/Users/x/karaoke'), []);
  const m = hostManifest('/h/party-host', [ID]);
  assert.equal(m.name, HOST_NAME);
  assert.deepEqual(m.allowed_origins, [`chrome-extension://${ID}/`]);
  assert.equal(m.type, 'stdio');
  const mac = browsers('darwin', '/Users/x');
  assert.equal(mac[0].hostsDir, '/Users/x/Library/Application Support/Google/Chrome/NativeMessagingHosts');
});

test("the room's secret lasts, until it's old or a new room is asked for", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kk-room-'));
  try {
    const file = path.join(dir, 'room.json');
    const a = roomSecret({ file, now: 1000 });
    assert.match(a, /^[\w-]{12}$/);
    assert.equal(roomSecret({ file, now: 1000 + 3600e3 }), a);
    assert.notEqual(roomSecret({ file, now: 1000 + 13 * 3600e3 }), a);
    const b = roomSecret({ file });
    assert.notEqual(roomSecret({ file, fresh: true }), b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the native host runs the server while Chrome keeps it open, and stops when told', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kk-host-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['party/native-host.mjs'], {
    env: { ...process.env, KARAOKE_PARTY_PORT: String(port), KARAOKE_PARTY_ROOM: path.join(dir, 'room.json') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const said = [];
    const r = new NativeReader((m) => said.push(m));
    p.stdout.on('data', (d) => r.push(d));
    for (let i = 0; i < 100 && !said.length; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(said[0]?.type, 'started');
    assert.match(said[0].joinUrl, new RegExp(`:${port}/\\?k=[\\w-]{12}$`));
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
    const exited = new Promise((res) => p.on('exit', res));
    p.stdin.write(encodeNative({ type: 'stop' }));
    assert.equal(await exited, 0);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  } finally {
    p.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the native host stops when Chrome closes the connection', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kk-host-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['party/native-host.mjs'], {
    env: { ...process.env, KARAOKE_PARTY_PORT: String(port), KARAOKE_PARTY_ROOM: path.join(dir, 'room.json') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    let started = false;
    const r = new NativeReader((m) => { if (m.type === 'started') started = true; });
    p.stdout.on('data', (d) => r.push(d));
    for (let i = 0; i < 100 && !started; i++) await new Promise((res) => setTimeout(res, 50));
    const exited = new Promise((res) => p.on('exit', res));
    p.stdin.end();
    assert.equal(await exited, 0);
  } finally {
    p.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installer: the launcher's paths stay one word whatever the folder is called", async () => {
  const { shQuote, batQuote } = await import('../party/install.mjs');
  const { execFileSync } = await import('node:child_process');
  for (const odd of ["/Users/x/it's mine", '/Users/x/$(touch pwned)', '/Users/x/`id`', '/Users/x/"quoted" dir']) {
    // sh hands the quoted word back exactly, running nothing in it
    assert.equal(execFileSync('/bin/sh', ['-c', `printf %s ${shQuote(odd)}`]).toString(), odd);
  }
  assert.equal(batQuote('C:\\\\Users\\\\100%\\\\node.exe'), '"C:\\\\Users\\\\100%%\\\\node.exe"');
});
