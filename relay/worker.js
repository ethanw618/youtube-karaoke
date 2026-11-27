// The phone queue's relay, on Cloudflare (deploy: see relay/README.md). It serves the phone page and
// introduces each phone to the karaoke computer for WebRTC; then they talk directly over the Wi-Fi.
//   GET /r/<room>    the phone page (the QR code's link; the room's secret follows in its #fragment)
//   GET /ws/<room>   WebSocket: ?role=host&token=… (the extension) or ?role=phone
// One Durable Object per room (relay/room.js has the rules). Its connections sleep between messages
// (WebSocket hibernation), so the room's state is rebuilt from them each time.

import { DurableObject } from 'cloudflare:workers';
import { RelayRoom, ROOM_ID } from './room.js';
import phoneHtml from '../party/phone.html';

const ROOM_TTL_MS = 24 * 3600 * 1000; // a room no one is in is forgotten after this

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === '/') return new Response('YouTube Karaoke: phone queue relay\n', { headers: { 'content-type': 'text/plain' } });
    const m = u.pathname.match(/^\/(r|ws)\/([^/]+)$/);
    if (!m || !ROOM_ID.test(m[2])) return new Response('Not found\n', { status: 404 });
    if (m[1] === 'r') {
      return new Response(phoneHtml, {
        headers: {
          'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        },
      });
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket\n', { status: 426 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[2])).fetch(req);
  },
};

export class Room extends DurableObject {
  /** The room as its connections and storage say. */
  async #room() {
    const [hostToken, nextPeer] = await Promise.all([this.ctx.storage.get('hostToken'), this.ctx.storage.get('nextPeer')]);
    const live = this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()).filter((a) => a && !a.gone);
    return new RelayRoom({
      hostToken: hostToken ?? null, nextPeer: nextPeer ?? 1,
      phones: live.filter((a) => a.role === 'phone').map((a) => a.peer),
      hostOnline: live.some((a) => a.role === 'host'),
    });
  }

  #deliver(sends) {
    for (const s of sends) {
      for (const ws of this.ctx.getWebSockets(s.to)) {
        if (ws.deserializeAttachment()?.gone) continue;
        try { ws.send(JSON.stringify(s.msg)); } catch { /* closing */ }
      }
    }
  }

  async fetch(req) {
    const u = new URL(req.url);
    const role = u.searchParams.get('role');
    const room = await this.#room();
    const res = room.connect(role, u.searchParams.get('token'));
    if (!res.ok) return new Response(`${res.reason}\n`, { status: 403 });
    if (role === 'host') {
      // the host reconnecting (its service worker restarted): the old connection goes quietly
      for (const old of this.ctx.getWebSockets('host')) {
        old.serializeAttachment({ ...old.deserializeAttachment(), gone: true });
        try { old.close(4000, 'replaced'); } catch { /* gone */ }
      }
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role === 'host' ? 'host' : res.peer]);
    server.serializeAttachment({ role, peer: res.peer ?? null });
    await this.ctx.storage.put({ hostToken: room.hostToken, nextPeer: room.nextPeer });
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
    this.#deliver(res.sends);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, text) {
    const a = ws.deserializeAttachment();
    if (!a || a.gone || typeof text !== 'string') return;
    this.#deliver((await this.#room()).message(a.role === 'host' ? 'host' : a.peer, text));
  }

  async webSocketClose(ws, code) {
    const a = ws.deserializeAttachment();
    try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch { /* closed */ }
    if (!a || a.gone) return;
    ws.serializeAttachment({ ...a, gone: true });
    const room = await this.#room();
    if (a.role === 'phone') room.phones.add(a.peer); // (still listed or not, it's this one leaving)
    else room.hostOnline = true;
    this.#deliver(room.close(a.role === 'host' ? 'host' : a.peer));
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws, 1011);
  }

  async alarm() {
    if (this.ctx.getWebSockets().some((ws) => !ws.deserializeAttachment()?.gone)) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
    } else {
      await this.ctx.storage.deleteAll();
    }
  }
}
