// The phone queue's server (party/server.mjs runs it from a terminal; party/native-host.mjs when
// the karaoke panel's "Start phone queue" button starts it). Phones on the same Wi-Fi scan its QR
// code, type their name and add songs; the karaoke tab picks the requests up from here every 2 s
// and puts the songs in its queue, taking turns between singers. Nothing goes to any other server,
// except YouTube: its search (youtube-search.mjs) and oEmbed (a pasted video's title).
//
// Phones need the room's secret (the k= in the QR code's link). Only this computer's karaoke tab
// can collect the requests: /host/ answers loopback connections only, with the extension's header,
// and never a web page's (no CORS, and a request with a web page's Origin is refused).

import http from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PARTY_PORT } from '../src/shared/party.js';
import { PartyRoom, oembedTitle } from '../src/shared/party-room.js';
import { searchYouTube } from '../src/shared/youtube-search.js';

const PHONE_PAGE = fileURLToPath(new URL('./phone.html', import.meta.url));

/** This computer's address on the local network (Wi-Fi or Ethernet), as phones reach it. */
export function lanAddress(forced = null) {
  if (forced) return forced;
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list || []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => ({ name, address: a.address })));
  // private ranges first, Wi-Fi/Ethernet names (en0, wlan0, eth0) before VPNs and bridges
  const rank = (a) => (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))\./.test(a.address) ? 0 : 2) + (/^(en|wl|eth)/.test(a.name) ? 0 : 1);
  all.sort((a, b) => rank(a) - rank(b));
  return all[0]?.address ?? '127.0.0.1';
}


/**
 * Starts the phone queue's server. @returns {Promise<{ joinUrl, port, address, close() }>}
 *   (rejects with err.code 'EADDRINUSE' if the port is taken: another copy already running?)
 * @param {{ port?: number, host?: string|null, secret: string, noTitles?: boolean, log?: (...a) => void }} o
 */
export function startPartyServer({ port = PARTY_PORT, host = null, secret, noTitles = false, log = console.error }) {
  const PORT = port;
  const SECRET = secret;
  const ADDRESS = lanAddress(host);
  const JOIN_URL = `http://${ADDRESS}:${PORT}/?k=${SECRET}`;

  const room = new PartyRoom({
    secret: SECRET,
    videoTitle: noTitles ? async () => '' : (id) => oembedTitle(id),
    search: noTitles ? async () => [] : (q) => searchYouTube(q), // tests: no network
  });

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
        if (u.pathname === '/host/sync' && req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return send(res, 400, { error: 'Bad request' }); }
        return send(res, 200, { ok: true, joinUrl: JOIN_URL, ops: room.hostSync(body) });
      }
        return send(res, 404, { error: 'Not found' });
      }
      if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
        return send(res, 200, await readFile(PHONE_PAGE), 'text/html; charset=utf-8');
      }
      if (u.pathname.startsWith('/api/')) {
        if (!room.checkSecret(u.searchParams.get('k') || '')) return send(res, 403, { error: 'Scan the QR code on the karaoke screen again' });
        if (u.pathname === '/api/state' && req.method === 'GET') return send(res, 200, room.phoneState());
        if (u.pathname === '/api/search' && req.method === 'GET') {
          const r = await room.search(u.searchParams.get('q'), ip);
          return send(res, r.status, r.body);
        }
        if (u.pathname === '/api/request' && req.method === 'POST') {
          let body;
          try { body = await readJson(req, 4096); } catch { return send(res, 400, { error: 'Bad request' }); }
          const r = await room.request(body, ip);
          return send(res, r.status, r.body);
        }
      }
      return send(res, 404, 'Not found', 'text/plain');
    } catch (err) {
      log(err);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '0.0.0.0', () => {
      server.off('error', reject);
      server.on('error', log);
      resolve({ joinUrl: JOIN_URL, port: PORT, address: ADDRESS, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}
