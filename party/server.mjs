#!/usr/bin/env node
// The phone queue's server, from a terminal (`npm run party`). The karaoke panel's "Start phone
// queue" button starts the same server without one (party/native-host.mjs, once
// party/install.mjs has set it up). See party/server-core.mjs.
//
//   node party/server.mjs [--port 8790] [--host 192.168.1.23] [--new-room] [--no-titles]
//   --new-room: a new QR code (secret) now; --no-titles: no YouTube lookups (tests)

import { PARTY_PORT } from '../src/shared/party.js';
import { qrEncode } from '../src/shared/qr.js';
import { startPartyServer } from './server-core.mjs';
import { roomSecret } from './room.mjs';

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const flag = (name) => process.argv.includes(`--${name}`);

/** The QR code in the terminal (two rows of modules per line). */
function terminalQr(text) {
  const { size, modules } = qrEncode(text);
  const q = 2, n = size + q * 2;
  const dark = (x, y) => x >= q && y >= q && x < size + q && y < size + q && modules[y - q][x - q];
  const lines = [];
  for (let y = 0; y < n; y += 2) {
    let s = '';
    for (let x = 0; x < n; x++) {
      const top = dark(x, y), bottom = y + 1 < n && dark(x, y + 1);
      // light on dark terminals: draw the light modules
      s += !top && !bottom ? '█' : !top ? '▀' : !bottom ? '▄' : ' ';
    }
    lines.push(s);
  }
  return lines.join('\n');
}

const port = Number(arg('port')) || PARTY_PORT;
// tests (--no-titles) get a room of their own, never the saved one
const secret = flag('no-titles') ? roomSecret({ file: '/dev/null/none', fresh: true }) : roomSecret({ fresh: flag('new-room') });

try {
  const { joinUrl, address } = await startPartyServer({ port, host: arg('host'), secret, noTitles: flag('no-titles') });
  console.log('\nKaraoke phone queue\n');
  console.log(terminalQr(joinUrl));
  console.log(`\nPhones on this Wi-Fi: scan the code, or open ${joinUrl}`);
  console.log('The karaoke panel shows this code too (Start phone queue).');
  if (address === '127.0.0.1' && !arg('host')) console.log('No network found: phones can\'t reach this computer. Try --host <its address>.');
  console.log('Stop with Ctrl+C.\n');
} catch (err) {
  if (err.code === 'EADDRINUSE') console.error(`Port ${port} is in use: is the phone queue already running?`);
  else console.error(err);
  process.exit(1);
}
