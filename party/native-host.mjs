#!/usr/bin/env node
// The phone queue, started by Chrome when the karaoke panel's "Start phone queue" is pressed
// (native messaging: party/install.mjs registers this once). It runs the server while Chrome keeps
// the connection open, and stops when the button is pressed again, the karaoke is turned off or
// its tab closed (the service worker's stopKaraoke), or Chrome closes. stdout is Chrome's message channel, so everything else goes to stderr.
//   → Chrome: { type: 'started', joinUrl } | { type: 'failed', code, reason }
//   ← Chrome: { type: 'stop' }

import { startPartyServer } from './server-core.mjs';
import { roomSecret } from './room.mjs';
import { encodeNative, NativeReader } from './native-messaging.mjs';

const log = (...a) => process.stderr.write(`${a.map(String).join(' ')}\n`);
console.log = log; // nothing but messages on stdout
const send = (msg) => new Promise((r) => process.stdout.write(encodeNative(msg), r));

let server = null;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await server?.close().catch(() => {});
  process.exit(0);
}

const reader = new NativeReader((m) => { if (m?.type === 'stop') stop(); });
process.stdin.on('data', (d) => reader.push(d));
process.stdin.on('end', stop); // Chrome closed the connection
process.stdin.on('error', stop);

try {
  // (tests run it on a port and room of their own; Chrome passes neither)
  const port = Number(process.env.KARAOKE_PARTY_PORT) || undefined;
  const file = process.env.KARAOKE_PARTY_ROOM || undefined;
  server = await startPartyServer({ port, secret: roomSecret({ file }), noTitles: !!process.env.KARAOKE_PARTY_PORT, log });
  await send({ type: 'started', joinUrl: server.joinUrl });
} catch (err) {
  // EADDRINUSE: one is already running (from a terminal): the karaoke tab uses that one
  await send({ type: 'failed', code: err.code || null, reason: String(err.message || err) });
  await stop();
}
