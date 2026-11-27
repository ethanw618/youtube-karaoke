// 16-bit PCM in base64, for sending audio in extension messages (they're JSON: no typed arrays).

/** @param {Float32Array} x samples in −1…1 @returns {string} */
export function encodePcm16(x) {
  const b = new Uint8Array(x.length * 2);
  for (let i = 0; i < x.length; i++) {
    const v = Math.round(Math.max(-1, Math.min(1, x[i])) * 32767);
    b[2 * i] = v & 255;
    b[2 * i + 1] = (v >> 8) & 255;
  }
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** @param {string} b64 @returns {Float32Array} */
export function decodePcm16(b64) {
  const bin = atob(b64);
  const out = new Float32Array(bin.length >> 1);
  for (let i = 0; i < out.length; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32767;
  }
  return out;
}
