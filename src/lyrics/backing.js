// Bracketed parts of a lyric line, "(…)" or "（…）": backing vocals, or a second singer's echo.
// The overlay colours them apart from the line's main part.

const BRACKET = /\([^)]*\)|（[^）]*）/g;

/** UTF-16 ranges [from, to) of the bracketed parts, brackets included. */
export function bracketRanges(text) {
  return [...String(text).matchAll(BRACKET)].map((m) => [m.index, m.index + m[0].length]);
}

/**
 * The line in order, as main and backing parts.
 * @returns {Array<{ from: number, to: number, backing: boolean }>}
 */
export function lineSegments(text) {
  const out = [];
  let at = 0;
  for (const [a, b] of bracketRanges(text)) {
    if (a > at) out.push({ from: at, to: a, backing: false });
    out.push({ from: a, to: b, backing: true });
    at = b;
  }
  if (at < text.length || !out.length) out.push({ from: at, to: text.length, backing: false });
  return out;
}
