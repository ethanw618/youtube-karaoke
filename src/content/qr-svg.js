// A QR code as an SVG element (built node by node: no HTML strings on YouTube's page).

import { qrEncode, qrPath } from '../shared/qr.js';

const NS = 'http://www.w3.org/2000/svg';

/** @param {string} text  @returns {SVGSVGElement} black on white, with its quiet zone */
export function qrSvg(text) {
  const { d, viewBox } = qrPath(qrEncode(text));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${viewBox} ${viewBox}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `QR code: ${text}`);
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', String(viewBox));
  bg.setAttribute('height', String(viewBox));
  bg.setAttribute('fill', '#ffffff');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', '#000000');
  svg.append(bg, p);
  return svg;
}
