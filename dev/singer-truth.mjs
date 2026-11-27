// Per-line singer truth for a duet kept locally in dev/media (not in git), from any of:
//   <song>-ktv-colours.txt    a KTV video's subtitle colours over time ("t blue red green" pixel
//                             counts every 0.25 s): a line's truth is the colour its sweep added
//   <song>-lyric-colours.txt  a colour-coded lyric video's static text ("t low high both" ink
//                             pixel counts every 0.25 s), or which singers' portraits are lit (1000
//                             in each lit column): a line's truth is the colour shown while sung
//   <song>-truth.json         per line index: "low" | "high" | "both" (what's known; wins)
import fs from 'node:fs';

const MEDIA = new URL('./media/', import.meta.url);
const rows = (name) => (fs.existsSync(new URL(name, MEDIA))
  ? fs.readFileSync(new URL(name, MEDIA), 'utf8').trim().split('\n').map((l) => l.split(/\s+/).map(Number)) : null);

/** @returns {(i: number, span: [number, number]|null) => 'low'|'high'|'both'|'pair'|null} */
export function singerTruth(song) {
  const ktvRows = rows(`${song}-ktv-colours.txt`), lyricRows = rows(`${song}-lyric-colours.txt`);
  const known = fs.existsSync(new URL(`${song}-truth.json`, MEDIA)) ? JSON.parse(fs.readFileSync(new URL(`${song}-truth.json`, MEDIA))) : {};
  // low / high / both / pair (both, different words) from the colours swept during [a, b]
  const ktv = (a, b) => {
    const g = [0, 0, 0];
    for (let k = 1; k < ktvRows.length; k++) {
      if (ktvRows[k][0] < a || ktvRows[k][0] > b) continue;
      for (let j = 0; j < 3; j++) { const d = ktvRows[k][j + 1] - ktvRows[k - 1][j + 1]; if (d > 25 && d < 400) g[j] += d; }
    }
    const tot = g[0] + g[1] + g[2];
    if (tot < 200) return null;
    const [B, R, G] = g.map((x) => x / tot);
    if (G >= 0.5) return 'both';
    if (B >= 0.3 && R >= 0.3) return 'pair';
    return B > R ? 'low' : 'high';
  };
  // from the text colours shown in the middle of [a, b]; black or grey "both" text has edges that
  // read as the darker singer's colour, hence 0.4
  const lyricText = (a, b) => {
    const g = [0, 0, 0];
    for (const [t, ...c] of lyricRows) if (t >= a + 0.2 && t <= b - 0.2) c.forEach((x, j) => { g[j] += x; });
    const tot = g[0] + g[1] + g[2];
    if (tot < 300) return null;
    const [lo, hi, both] = g.map((x) => x / tot);
    if (both >= 0.4) return 'both';
    if (lo >= 0.3 && hi >= 0.3) return 'pair';
    return lo > hi ? 'low' : 'high';
  };
  // (both singing over a line with a bracketed part: its bracket is the other singer's, so either
  // singer for the line is right, as for a KTV pair)
  const check = fs.existsSync(new URL(`${song}-check.json`, MEDIA)) ? JSON.parse(fs.readFileSync(new URL(`${song}-check.json`, MEDIA))) : null;
  return (i, span) => {
    const t = known[i] ?? (!span ? null : ktvRows ? ktv(span[0], span[1]) : lyricRows ? lyricText(span[0], span[1]) : null);
    return t === 'both' && check?.lines[i]?.bracket ? 'pair' : t;
  };
}
