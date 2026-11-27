// The phone queue with no install: this extension hosts the room itself. The relay (relay/, on
// Cloudflare) introduces each phone; then phone and computer talk directly (WebRTC data channel,
// over the room's Wi-Fi). A phone must first show the room's secret (from the QR code's link),
// which the relay never sees. Its requests then go to the same PartyRoom the local server uses.
// Runs in the offscreen document, which lives while the karaoke is on.
//
// Over the data channel (JSON):  phone → { t: 'auth', k } | { t: 'call', id, path, body?, query? }
//                                  host → { t: 'auth', ok } | { t: 'reply', id, status, body }
//   path: 'state' | 'search' (query.q) | 'request' (body), as the local server's /api/…

import { PartyRoom, oembedTitle } from '../shared/party-room.js';
import { searchYouTube } from '../shared/youtube-search.js';

export const ICE_SERVERS = [{ urls: 'stun:stun.cloudflare.com:3478' }];
const MAX_PEERS = 50;
const AUTH_MS = 10000; // a phone that doesn't show the secret by then is dropped
const MAX_CALL = 8192;

export class PartyHost {
  /**
   * @param {{ relayUrl: string, room: string, token: string, secret: string,
   *   deps?: { WebSocket?, RTCPeerConnection?, search?, videoTitle? } }} o
   */
  constructor({ relayUrl, room, token, secret, deps = {} }) {
    this.WS = deps.WebSocket || globalThis.WebSocket;
    this.PC = deps.RTCPeerConnection || globalThis.RTCPeerConnection;
    this.room = new PartyRoom({ secret, videoTitle: deps.videoTitle || ((id) => oembedTitle(id)), search: deps.search || ((q) => searchYouTube(q)) });
    const base = relayUrl.replace(/\/+$/, '');
    this.joinUrl = `${base}/r/${room}#k=${secret}`;
    this.wsUrl = `${base.replace(/^http/, 'ws')}/ws/${room}?role=host&token=${encodeURIComponent(token)}`;
    this.peers = new Map(); // peer → { pc, channel, authed, pendingIce }
    this.online = false;
    this.error = null;
    this.stopped = false;
    this.retryMs = 1000;
    this.#connect();
  }

  #connect() {
    if (this.stopped) return;
    let ws;
    try { ws = new this.WS(this.wsUrl); } catch (err) { this.#lost(String(err?.message || err)); return; }
    this.ws = ws;
    ws.onopen = () => { this.online = true; this.error = null; this.retryMs = 1000; };
    ws.onmessage = (e) => { this.#onRelay(e.data).catch((err) => console.warn('karaoke: phone queue:', err)); };
    ws.onclose = () => { if (this.ws === ws) this.#lost(this.online ? null : "can't reach the phone queue's relay"); };
  }

  #lost(error) {
    this.online = false;
    if (error) this.error = error;
    if (this.stopped) return;
    setTimeout(() => this.#connect(), this.retryMs);
    this.retryMs = Math.min(30000, this.retryMs * 2);
  }

  #signal(to, data) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: 'signal', to, data }));
  }

  async #onRelay(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m?.type === 'leave') this.#drop(m.peer);
    else if (m?.type === 'signal' && typeof m.from === 'string' && m.data) await this.#onSignal(m.from, m.data);
  }

  async #onSignal(peer, data) {
    if (data.sdp?.type === 'offer') {
      this.#drop(peer); // a phone starting over
      if (this.peers.size >= MAX_PEERS) return;
      const pc = new this.PC({ iceServers: ICE_SERVERS });
      const p = { pc, channel: null, authed: false, pendingIce: [] };
      this.peers.set(peer, p);
      pc.onicecandidate = (e) => { if (e.candidate) this.#signal(peer, { candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) this.#drop(peer, p); };
      pc.ondatachannel = (e) => this.#channel(peer, p, e.channel);
      await pc.setRemoteDescription(data.sdp);
      for (const c of p.pendingIce) await pc.addIceCandidate(c).catch(() => {});
      p.pendingIce = null;
      await pc.setLocalDescription(await pc.createAnswer());
      this.#signal(peer, { sdp: pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription });
    } else if (data.candidate) {
      const p = this.peers.get(peer);
      if (!p) return;
      if (p.pendingIce) p.pendingIce.push(data.candidate);
      else await p.pc.addIceCandidate(data.candidate).catch(() => {});
    }
  }

  #channel(peer, p, ch) {
    p.channel = ch;
    const timer = setTimeout(() => { if (!p.authed) this.#drop(peer, p); }, AUTH_MS);
    const say = (m) => { if (ch.readyState === 'open') ch.send(JSON.stringify(m)); };
    ch.onmessage = async (e) => {
      if (typeof e.data !== 'string' || e.data.length > MAX_CALL) return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (!p.authed) {
        // first the room's secret, or nothing
        if (m?.t === 'auth' && this.room.checkSecret(m.k)) {
          p.authed = true;
          clearTimeout(timer);
          say({ t: 'auth', ok: true });
        } else {
          say({ t: 'auth', ok: false });
          setTimeout(() => this.#drop(peer, p), 200);
        }
        return;
      }
      if (m?.t !== 'call') return;
      const r = await this.#call(m, peer);
      say({ t: 'reply', id: m.id, status: r.status, body: r.body });
    };
  }

  async #call(m, peer) {
    if (m.path === 'state') return { status: 200, body: this.room.phoneState() };
    if (m.path === 'search') return this.room.search(m.query?.q, peer);
    if (m.path === 'request') return this.room.request(m.body, peer);
    return { status: 404, body: { error: 'Not found' } };
  }

  #drop(peer, which = null) {
    const p = this.peers.get(peer);
    if (!p || (which && p !== which)) return;
    this.peers.delete(peer);
    try { p.channel?.close(); } catch { /* closed */ }
    try { p.pc.close(); } catch { /* closed */ }
  }

  /** The karaoke tab's sync (as the local server's /host/sync). */
  sync(body) {
    return { ok: true, joinUrl: this.joinUrl, ops: this.room.hostSync(body), relay: { online: this.online, error: this.error } };
  }

  stop() {
    this.stopped = true;
    try { this.ws?.close(); } catch { /* closed */ }
    for (const peer of [...this.peers.keys()]) this.#drop(peer);
  }
}
