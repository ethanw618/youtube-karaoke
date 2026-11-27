// Hong Kong KTV-style lyric overlay drawn inside YouTube's player:
// upper line on the left, lower line on the right, a blue sweep over the sung part,
// countdown dots before each run of lines.

import { frameState } from '../lyrics/schedule.js';
import { lineSegments } from '../lyrics/backing.js';
import { qrSvg } from './qr-svg.js';

/** Font size that makes a line fit: base if it fits, else scaled down, never below minSize. */
export function fitFontSize(textWidthAtBase, maxWidth, baseSize, minSize = 14) {
  if (textWidthAtBase <= maxWidth) return baseSize;
  return Math.max(minSize, Math.floor(baseSize * maxWidth / textWidthAtBase));
}

const BASE_SIZE_RATIO = 0.065; // of player height
const MAX_WIDTH_RATIO = 0.88; // of player width

export class Overlay {
  constructor(playerEl) {
    this.player = playerEl;
    this.schedule = null;
    this.root = document.createElement('div');
    this.root.className = 'kk-overlay';
    this.band = el('div', 'kk-band');
    this.dots = el('div', 'kk-dots');
    this.lines = [this.#makeLine('kk-upper'), this.#makeLine('kk-lower')];
    this.countdown = el('div', 'kk-countdown');
    this.root.append(this.band, this.dots, ...this.lines.map((l) => l.box), this.countdown);
    playerEl.appendChild(this.root);
    this.resize = new ResizeObserver(() => this.#layout());
    this.resize.observe(playerEl);
    this.#layout();
  }

  #makeLine(cls) {
    const box = el('div', `kk-line ${cls}`);
    const label = el('span', 'kk-label'); // a duet's "男：" where the singer changes
    const text = el('span', 'kk-text');
    const base = el('span', 'kk-base');
    const sung = el('span', 'kk-sung');
    text.append(base, sung);
    box.append(label, text);
    return { box, label, base, sung, index: -1, text: null, labelText: '', edges: null, width: 0, singer: '', pair: false };
  }

  #layout() {
    const { clientWidth: w, clientHeight: h } = this.player;
    this.baseSize = Math.max(14, Math.round(h * BASE_SIZE_RATIO));
    this.maxWidth = w * MAX_WIDTH_RATIO;
    this.root.style.setProperty('--kk-size', `${this.baseSize}px`);
    for (const line of this.lines) line.index = -1; // force re-measure
  }

  setSchedule(schedule) {
    this.schedule = schedule;
    for (const line of this.lines) { line.index = -1; this.#hideLine(line); }
    this.dots.textContent = '';
  }

  /** New timings for the same lines (same indexes): keeps what's on screen, no flicker. */
  updateSchedule(schedule) {
    this.schedule = schedule;
  }

  /** The phone queue's QR code, big on the video for the room to scan; null hides it. */
  setPartyQr(url) {
    if ((this.partyQr?.dataset.url ?? null) === (url || null)) return;
    this.partyQr?.remove();
    this.partyQr = null;
    if (!url) return;
    const box = el('div', 'kk-party-big');
    box.dataset.url = url;
    const cap = el('div', 'kk-party-cap');
    cap.textContent = 'Scan to add your song';
    box.append(qrSvg(url), cap);
    this.root.append(box);
    this.partyQr = box;
  }

  setBand(on) {
    this.band.classList.toggle('kk-on', on);
  }

  /** Message over the video while the AI gets ready ("Getting the backing track ready… 7"), or null. */
  setCountdown(text) {
    this.countdown.textContent = text || '';
    this.countdown.classList.toggle('kk-on', !!text);
  }

  setVisible(on) {
    this.root.style.display = on ? '' : 'none';
  }

  render(t) {
    if (!this.schedule) return;
    const state = frameState(this.schedule, t);
    state.slots.forEach((slot, i) => this.#renderLine(this.lines[i], slot));
    if (this.dots.childElementCount !== state.dots) {
      this.dots.replaceChildren(...Array.from({ length: state.dots }, () => el('span', 'kk-dot')));
    }
  }

  #renderLine(line, slot) {
    if (!slot) { this.#hideLine(line); return; }
    // a shown line keeps its label: one appearing or going as voices are told apart would shift
    // the text sideways (its colour may still change: it only shows as the line is sung)
    if (line.index !== slot.index || line.text !== slot.text) this.#setText(line, slot.text, slot.index, slot.label ? slot.label + (/^[\x20-\x7e]+$/.test(slot.label) ? ': ' : '：') : '');
    // sung at once by both, with different words: the two parts centred, KTV style
    if (line.pair !== slot.pair) { line.box.classList.toggle('kk-pair', slot.pair); line.pair = slot.pair; }
    // a duet: the sung colour follows who sings the line (overlay.css .kk-s-*)
    const singer = slot.singer ? `kk-s-${slot.singer}` : '';
    if (line.singer !== singer) {
      if (line.singer) line.box.classList.remove(line.singer);
      if (singer) line.box.classList.add(singer);
      line.singer = singer;
    }
    this.#clip(line, line.sung, slot.sweep, slot.text);
  }

  /** Shows a sung layer up to a sweep position. */
  #clip(line, layer, { charIndex, charFraction }, text) {
    let px;
    if (charIndex >= text.length) px = line.width;
    else {
      const e = line.edges[charIndex];
      px = e.left + charFraction * (e.right - e.left);
    }
    const pad = Math.ceil(this.baseSize * 0.3);
    layer.style.clipPath = px <= 0
      ? 'inset(0 100% 0 0)' // nothing sung yet: hide the sung layer's outline too
      : `inset(-${pad}px ${Math.max(0, line.width - px)}px -${pad}px -${pad}px)`;
  }

  #setText(line, text, index, labelText = '') {
    line.index = index;
    line.text = text;
    line.labelText = labelText;
    line.label.textContent = labelText;
    line.box.style.display = '';
    // bracketed parts (backing vocals) in spans of their own, coloured apart (overlay.css .kk-bk)
    const fill = (layer) => layer.replaceChildren(...lineSegments(text).map(({ from, to, backing }) => {
      const s = el('span', backing ? 'kk-bk' : 'kk-main');
      s.textContent = text.slice(from, to);
      return s;
    }));
    fill(line.base);
    fill(line.sung);
    line.box.style.fontSize = `${this.baseSize}px`;
    const size = fitFontSize(line.box.getBoundingClientRect().width, this.maxWidth, this.baseSize);
    line.box.style.fontSize = `${size}px`;
    // measure each character's horizontal extent once per line
    const nodes = [...line.base.children].map((span) => span.firstChild);
    let segStart = 0;
    const at = nodes.map((n) => { const a = segStart; segStart += n.length; return a; });
    // the text node holding UTF-16 index i, and i's offset in it
    const locate = (i) => { let k = 0; while (k + 1 < nodes.length && at[k + 1] <= i) k++; return [nodes[k], i - at[k]]; };
    const origin = line.base.getBoundingClientRect().left;
    const range = document.createRange();
    // edges is indexed by UTF-16 position (as sweepPosition's charIndex is); a surrogate pair
    // is measured as one character.
    line.edges = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xdc00 && code <= 0xdfff && i > 0) { line.edges.push(line.edges[i - 1]); continue; }
      const isPair = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length;
      const [node, off] = locate(i);
      range.setStart(node, off);
      range.setEnd(node, off + (isPair ? 2 : 1));
      const r = range.getBoundingClientRect();
      line.edges.push({ left: r.left - origin, right: r.right - origin });
    }
    line.width = line.base.getBoundingClientRect().width;
  }

  #hideLine(line) {
    line.box.style.display = 'none';
    line.index = -1;
  }

  destroy() {
    this.resize.disconnect();
    this.root.remove();
  }
}

function el(tag, className) {
  const e = document.createElement(tag);
  e.className = className;
  return e;
}
