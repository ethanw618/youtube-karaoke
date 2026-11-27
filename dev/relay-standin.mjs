#!/usr/bin/env node
// Dev-only: the relay (relay/worker.js) on this computer, for trying the no-install phone queue
// without deploying it. The same room rules (relay/room.js) over a minimal WebSocket server; it
// also serves the repository's files, so dev/party-relay-check.html can host a room here.
//   node dev/relay-standin.mjs [port]   then open http://localhost:<port>/dev/party-relay-check.html

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { RelayRoom, ROOM_ID } from '../relay/room.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2]) || 8789;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };
const rooms = new Map(); // id → { room: RelayRoom, sockets: Map<'host'|peer, socket> }

/** A text frame (server → client, unmasked). */
function frame(text, opcode = 1) {
  const data = Buffer.from(text);
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127, 0, 0, 0, 0]), Buffer.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255])]);
  return Buffer.concat([head, data]);
}

/** Reads client frames (masked); calls onText for each text message, onClose at a close frame. */
function reader(onText, onClose) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const op = buf[0] & 15;
      let n = buf[1] & 127, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      const masked = buf[1] & 128;
      if (buf.length < at + (masked ? 4 : 0) + n) return;
      const mask = masked ? buf.subarray(at, at + 4) : null;
      at += masked ? 4 : 0;
      const data = Buffer.from(buf.subarray(at, at + n));
      if (mask) for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + n);
      if (op === 1) onText(data.toString('utf8'));
      else if (op === 8) onClose();
    }
  };
}

function deliver(r, sends) {
  for (const s of sends) r.sockets.get(s.to)?.write(frame(JSON.stringify(s.msg)));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = u.pathname.match(/^\/r\/([^/]+)$/);
  try {
    if (m && ROOM_ID.test(m[1])) {
      res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
      return res.end(await readFile(path.join(ROOT, 'party/phone.html')));
    }
    const file = path.join(ROOT, path.normalize(u.pathname));
    if (!file.startsWith(ROOT + path.sep) || !/^\/(src|dev|relay|party)\//.test(u.pathname)) throw new Error('no');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.on('upgrade', (req, socket) => {
  const u = new URL(req.url, 'http://x');
  const m = u.pathname.match(/^\/ws\/([^/]+)$/);
  if (!m || !ROOM_ID.test(m[1])) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
  if (!rooms.has(m[1])) rooms.set(m[1], { room: new RelayRoom(), sockets: new Map() });
  const r = rooms.get(m[1]);
  const role = u.searchParams.get('role');
  const res = r.room.connect(role, u.searchParams.get('token'));
  if (!res.ok) { socket.end(`HTTP/1.1 403 Forbidden\r\n\r\n${res.reason}`); return; }
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const who = role === 'host' ? 'host' : res.peer;
  if (who === 'host') r.sockets.get('host')?.destroy();
  r.sockets.set(who, socket);
  deliver(r, res.sends);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (r.sockets.get(who) !== socket) return; // replaced
    r.sockets.delete(who);
    deliver(r, r.room.close(who));
    socket.destroy();
  };
  socket.on('data', reader((text) => deliver(r, r.room.message(who, text)), close));
  socket.on('close', close);
  socket.on('error', close);
});

server.listen(PORT, () => console.log(`relay stand-in: http://localhost:${PORT}/dev/party-relay-check.html`));
