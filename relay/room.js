// One phone-queue room on the relay: introduces phones to the karaoke computer (the "host": the
// extension) by passing their WebRTC offers, answers and candidates along. After that the two talk
// directly, over the room's Wi-Fi; nothing they say goes through here. The room's secret never
// comes here either (it's in the QR link's #fragment, which browsers don't send): phones prove they
// hold it to the host, over the direct connection.
//
// Pure logic: relay/worker.js runs it in a Cloudflare Durable Object, dev/relay-standin.mjs locally.
// Messages (JSON):
//   host → { type: 'signal', to: peer, data }          phone → { type: 'signal', data }
//   → host { type: 'join'|'leave', peer } | { type: 'signal', from: peer, data }
//   → phone { type: 'hello', peer, host: boolean } | { type: 'host', online } | { type: 'signal', data }

export const ROOM_ID = /^[\w-]{16,40}$/;
export const MAX_PHONES = 50;
export const MAX_MESSAGE = 16 * 1024; // an offer with its candidates is a few kB

/**
 * @typedef {{ to: 'host'|string, msg: object }} Send   (a phone by its peer id)
 */
export class RelayRoom {
  /** @param {{ hostToken?: string|null, phones?: string[], hostOnline?: boolean, nextPeer?: number }} [saved] */
  constructor(saved = {}) {
    this.hostToken = saved.hostToken ?? null; // the first host's: only it may be the host again
    this.hostOnline = !!saved.hostOnline;
    this.phones = new Set(saved.phones || []);
    this.nextPeer = saved.nextPeer || 1;
  }

  /**
   * Someone connecting. @returns {{ ok: false, reason } | { ok: true, role, peer?, sends: Send[] }}
   *   (a phone gets a peer id; the host claims the room with its token)
   */
  connect(role, token = null) {
    if (role === 'host') {
      if (typeof token !== 'string' || !/^[\w-]{16,64}$/.test(token)) return { ok: false, reason: 'bad token' };
      if (this.hostToken !== null && this.hostToken !== token) return { ok: false, reason: 'not this room\'s host' };
      this.hostToken = token;
      this.hostOnline = true;
      return { ok: true, role, sends: [...this.phones].map((p) => ({ to: p, msg: { type: 'host', online: true } })) };
    }
    if (role === 'phone') {
      if (this.phones.size >= MAX_PHONES) return { ok: false, reason: 'room full' };
      const peer = `p${this.nextPeer++}`;
      this.phones.add(peer);
      const sends = [{ to: peer, msg: { type: 'hello', peer, host: this.hostOnline } }];
      if (this.hostOnline) sends.push({ to: 'host', msg: { type: 'join', peer } });
      return { ok: true, role, peer, sends };
    }
    return { ok: false, reason: 'bad role' };
  }

  /** A message from the host, or from phone `from`. @returns {Send[]} */
  message(from, text) {
    if (typeof text !== 'string' || text.length > MAX_MESSAGE) return [];
    let m;
    try { m = JSON.parse(text); } catch { return []; }
    if (!m || m.type !== 'signal' || m.data === undefined) return [];
    if (from === 'host') {
      if (typeof m.to !== 'string' || !this.phones.has(m.to)) return [];
      return [{ to: m.to, msg: { type: 'signal', data: m.data } }];
    }
    if (!this.phones.has(from) || !this.hostOnline) return [];
    return [{ to: 'host', msg: { type: 'signal', from, data: m.data } }];
  }

  /** Someone gone. @returns {Send[]} */
  close(from) {
    if (from === 'host') {
      this.hostOnline = false;
      return [...this.phones].map((p) => ({ to: p, msg: { type: 'host', online: false } }));
    }
    if (!this.phones.delete(from)) return [];
    return this.hostOnline ? [{ to: 'host', msg: { type: 'leave', peer: from } }] : [];
  }

  /** What to keep while the room sleeps. */
  save() {
    return { hostToken: this.hostToken, hostOnline: this.hostOnline, phones: [...this.phones], nextPeer: this.nextPeer };
  }
}
