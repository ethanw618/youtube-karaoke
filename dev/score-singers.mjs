// Dev check: how a duet-sim run's singer colours (each line's when it first appeared on screen)
// compare with the truth (dev/singer-truth.mjs).
// node dev/score-singers.mjs <song-sim.json> <song> [-v]
import fs from 'node:fs';
import { singerTruth } from './singer-truth.mjs';

const MEDIA = new URL('./media/', import.meta.url);
const [simFile, song] = process.argv.slice(2);
const sim = JSON.parse(fs.readFileSync(new URL(simFile, MEDIA)));
const truth = singerTruth(song);
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

const good = (t, x) => t === x || (t === 'pair' && (x === 'low' || x === 'high'));
let n = 0, ok = 0, blank = 0;
const str = [];
sim.singers.forEach((s, i) => {
  const shown = sim.firstSinger?.[i] !== undefined ? sim.firstSinger[i] : s;
  str.push({ low: 'l', high: 'h', both: 'b' }[shown] ?? '.');
  const sp = sim.spans[i];
  const t = truth(i, sp);
  if (!t) return;
  n++;
  ok += good(t, shown);
  blank += !good(t, shown) && !shown;
  if (process.argv.includes('-v') && !good(t, shown)) console.log(`  ${i} ${sp ? fmt(sp[0]) : ''} truth ${t}, shown ${shown}`);
});
console.log(`${simFile}: ${ok}/${n} lines right as shown, ${n - ok - blank} wrong colour, ${blank} uncoloured; ${sim.summary?.length ?? '?'} glitches; ${sim.prints ?? 0} voice prints`);
console.log(`  ${str.join('')}`);
