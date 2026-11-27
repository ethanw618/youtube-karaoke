#!/usr/bin/env node
// The phone queue's companion server: run it on the computer that does the karaoke
// (`npm run party`). Phones on the same Wi-Fi scan its QR code, type their name and paste a YouTube
// link; the karaoke tab (with "Phones can add songs" on in its panel) picks the requests up from
// here every 2 s and puts the songs in its queue, taking turns between singers. Nothing goes to any
// other server, except YouTube: its search (party/youtube-search.mjs) and oEmbed (a pasted video's
// title).
//
// Phones need the room's secret (the k= in the QR code's link). Only this computer's karaoke tab
// can collect the requests: /host/ answers loopback connections only, with the extension's header,
// and never a web page's (no CORS, and a request with a web page's Origin is refused).
//
//   node party/server.mjs [--port 8790] [--host 192.168.1.23] [--no-titles]

import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PARTY_PORT, parseVideoLink, QUEUE_OPS, CONTROL_OPS } from '../src/shared/party.js';
import { cleanSinger, isVideoId, normalizeQueue } from '../src/shared/queue.js';
import { qrEncode } from '../src/shared/qr.js';
import { searchYouTube } from './youtube-search.mjs';

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const PORT = Number(arg('port')) || PARTY_PORT;
const SECRET = crypto.randomBytes(9).toString('base64url'); // a new room each run
const HOST_SEEN_MS = 10000; // the karaoke tab counts as connected this long after its last sync
const MAX_INBOX = 200;
const RATE = { windowMs: 60000, max: 30 }; // requests per phone (IP) per minute
const PHONE_PAGE = fileURLToPath(new URL('./phone.html', import.meta.url));

/** This computer's address on the local network (Wi-Fi or Ethernet), as phones reach it. */
function lanAddress() {
  const forced = arg('host');
  if (forced) return forced;
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list || []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => ({ name, address: a.address })));
  // private ranges first, Wi-Fi/Ethernet names (en0, wlan0, eth0) before VPNs and bridges
  const rank = (a) => (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))\./.test(a.address) ? 0 : 2) + (/^(en|wl|eth)/.test(a.name) ? 0 : 1);
  all.sort((a, b) => rank(a) - rank(b));
  return all[0]?.address ?? '127.0.0.1';
}

const ADDRESS = lanAddress();
const JOIN_URL = `http://${ADDRESS}:${PORT}/?k=${SECRET}`;

const state = {
  inbox: [], // requests from phones, not yet collected by the karaoke tab
  queue: [], // the queue as the karaoke tab last said (it decides)
  now: null, // the song on screen: { id, title, singer? }
  shuffle: false, // the karaoke tab plays the queue in random order
  paused: false, // the song on screen is paused
  hostSeen: 0,
};
const hits = new Map(); // ip → times of recent requests

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('too big');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const secretOk = (u) => {
  const k = u.searchParams.get('k') || '';
  return k.length === SECRET.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(SECRET));
};

function limited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < RATE.windowMs);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE.max;
}

/** A video's title from YouTube's oEmbed ('' if it can't be had in a few seconds). */
async function videoTitle(id) {
  if (process.argv.includes('--no-titles')) return ''; // tests: no network
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
      { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return '';
    const j = await r.json();
    return typeof j.title === 'string' ? j.title.slice(0, 200) : '';
  } catch {
    return '';
  }
}

/** Phones: what's queued and on screen, and their requests the karaoke tab hasn't picked up. */
function phoneState() {
  return {
    queue: state.queue,
    now: state.now,
    connected: Date.now() - state.hostSeen < HOST_SEEN_MS,
    shuffle: state.shuffle,
    paused: state.paused,
    waiting: state.inbox.filter((o) => o.op === 'add').map(({ id, title, singer }) => ({ id, title, singer })),
  };
}

async function onPhoneRequest(req, res, ip) {
  if (limited(ip)) return send(res, 429, { error: 'Too many requests: wait a minute' });
  let body;
  try { body = await readJson(req, 4096); } catch { return send(res, 400, { error: 'Bad request' }); }
  const singer = cleanSinger(body.singer);
  const op = body.op;
  if (op === 'add') {
    if (!singer) return send(res, 400, { error: 'Type your name first' });
    const id = parseVideoLink(body.link);
    if (!id) return send(res, 400, { error: "That isn't a YouTube video link" });
    if (state.queue.some((s) => s.id === id) || state.inbox.some((o) => o.op === 'add' && o.id === id)) {
      return send(res, 409, { error: 'That song is already in the queue' });
    }
    if (state.inbox.length >= MAX_INBOX) return send(res, 503, { error: 'The queue is busy: try again soon' });
    // the title from the phone's search results, else looked up
    const title = (typeof body.title === 'string' && body.title.trim().slice(0, 200)) || await videoTitle(id);
    state.inbox.push({ op, id, title, singer, at: Date.now() });
    return send(res, 200, { ok: true, id, title });
  }
  if (state.inbox.length >= MAX_INBOX) return send(res, 503, { error: 'The queue is busy: try again soon' });
  if (QUEUE_OPS.includes(op) && isVideoId(body.id)) {
    // a song still waiting to be picked up just goes; a queued one is the karaoke tab's to change
    const waiting = state.inbox.findIndex((o) => o.op === 'add' && o.id === body.id);
    if (op === 'remove' && waiting >= 0) state.inbox.splice(waiting, 1);
    else state.inbox.push({ op, id: body.id, singer, at: Date.now() });
    return send(res, 200, { ok: true });
  }
  if (CONTROL_OPS.includes(op)) {
    state.inbox.push({ op, nowId: isVideoId(body.nowId) ? body.nowId : null, on: body.on === true, singer, at: Date.now() });
    if (op === 'pause' || op === 'play') state.paused = op === 'pause'; // shown at once; the tab's next sync says for sure
    if (op === 'shuffle') state.shuffle = body.on === true;
    return send(res, 200, { ok: true });
  }
  return send(res, 400, { error: 'Bad request' });
}

/** The karaoke tab, every 2 s: its queue and song in, the phones' requests out. */
async function onHostSync(req, res) {
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'Bad request' }); }
  state.queue = normalizeQueue(body.queue);
  const now = body.now && isVideoId(body.now.id)
    ? { id: body.now.id, title: typeof body.now.title === 'string' ? body.now.title.slice(0, 200) : '', singer: cleanSinger(body.now.singer) || undefined }
    : null;
  state.now = now;
  state.shuffle = body.shuffle === true;
  state.paused = body.paused === true;
  state.hostSeen = Date.now();
  const ops = state.inbox.splice(0);
  // the tab said how things were before it saw these: what phones just asked for shows meanwhile
  for (const o of ops) {
    if (o.op === 'pause' || o.op === 'play') state.paused = o.op === 'pause';
    if (o.op === 'shuffle') state.shuffle = o.on;
  }
  return send(res, 200, { ok: true, joinUrl: JOIN_URL, ops });
}

const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

const server = http.createServer(async (req, res) => {
  const ip = req.socket.remoteAddress || '';
  let u;
  try { u = new URL(req.url, `http://${req.headers.host || 'localhost'}`); } catch { return send(res, 400, 'Bad request', 'text/plain'); }
  try {
    if (u.pathname.startsWith('/host/')) {
      // only this computer's karaoke tab: a loopback connection, to a loopback name (no DNS
      // rebinding), with the extension's header, and no web page's Origin
      const hostName = (req.headers.host || '').replace(/:\d+$/, '');
      const origin = req.headers.origin || '';
      if (!isLoopback(ip) || !['127.0.0.1', 'localhost', '[::1]'].includes(hostName)
        || req.headers['x-karaoke-host'] !== '1' || (origin && !origin.startsWith('chrome-extension://'))) {
        return send(res, 403, { error: 'Forbidden' });
      }
      if (u.pathname === '/host/sync' && req.method === 'POST') return await onHostSync(req, res);
      return send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      return send(res, 200, await readFile(PHONE_PAGE), 'text/html; charset=utf-8');
    }
    if (u.pathname.startsWith('/api/')) {
      if (!secretOk(u)) return send(res, 403, { error: 'Scan the QR code on the karaoke screen again' });
      if (u.pathname === '/api/state' && req.method === 'GET') return send(res, 200, phoneState());
      if (u.pathname === '/api/search' && req.method === 'GET') {
        if (limited(ip)) return send(res, 429, { error: 'Too many requests: wait a minute' });
        if (process.argv.includes('--no-titles')) return send(res, 200, { results: [] }); // tests: no network
        return send(res, 200, { results: await searchYouTube(u.searchParams.get('q')) });
      }
      if (u.pathname === '/api/request' && req.method === 'POST') return await onPhoneRequest(req, res, ip);
    }
    return send(res, 404, 'Not found', 'text/plain');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong' });
  }
});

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

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is in use: is the phone queue already running?`);
  else console.error(err);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\nKaraoke phone queue\n');
  console.log(terminalQr(JOIN_URL));
  console.log(`\nPhones on this Wi-Fi: scan the code, or open ${JOIN_URL}`);
  console.log('In the karaoke panel, turn on "Phones can add songs" (it shows this code too).');
  if (ADDRESS === '127.0.0.1' && !arg('host')) console.log('No network found: phones can\'t reach this computer. Try --host <its address>.');
  console.log('Stop with Ctrl+C.\n');
});
