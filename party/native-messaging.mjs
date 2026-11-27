// Chrome's native messaging framing: each message is JSON, after its length (4 bytes, little-endian).

/** @returns {Buffer} the framed message */
export function encodeNative(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** Gathers stdin's bytes into whole messages, for onMessage. */
export class NativeReader {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + n) break;
      const body = this.buf.subarray(4, 4 + n).toString('utf8');
      this.buf = this.buf.subarray(4 + n);
      let msg = null;
      try { msg = JSON.parse(body); } catch { /* not ours */ }
      if (msg !== null) this.onMessage(msg);
    }
  }
}
