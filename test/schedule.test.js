import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSchedule, frameState, sweepPosition } from '../src/lyrics/schedule.js';

const L = (start, end, text = `l${start}`, breakBefore = false) => ({ start, end, text, breakBefore });
const run4 = () => buildSchedule([L(5, 8, 'a', true), L(8, 11, 'b'), L(11, 14, 'c'), L(14, 17, 'd')]);

test('alternates slots', () => {
  assert.deepEqual(run4().items.map(i => i.slot), [0, 1, 0, 1]);
});

test('first pair shows leadSec early', () => {
  const s = run4();
  assert.equal(s.items[0].showFrom, 1);
  assert.equal(s.items[1].showFrom, 1);
});

test('third line replaces first when first ends (held lit a moment)', () => {
  const s = run4();
  assert.equal(s.items[2].showFrom, 8.15);
  assert.equal(s.items[0].hideAt, 8.15);
});

test('last two held then cleared', () => {
  const s = run4();
  assert.equal(s.items[2].hideAt, 18);
  assert.equal(s.items[3].hideAt, 18);
});

const withBreak = () => buildSchedule([L(5, 8, 'a', true), L(8, 11, 'b'), L(11, 14, 'c'), L(25, 28, 'd', true)]);

test('break restarts at slot 0', () => {
  assert.equal(withBreak().items[3].slot, 0);
});

test('screen clear during break', () => {
  assert.deepEqual(frameState(withBreak(), 20).slots, [null, null]);
});

test('countdown dots', () => {
  const s = withBreak();
  assert.equal(frameState(s, 21.5).dots, 4);
  assert.equal(frameState(s, 23.2).dots, 2);
  assert.equal(frameState(s, 25).dots, 0);
  assert.deepEqual(s.countdowns, [{ from: 1, to: 5 }, { from: 21, to: 25 }]);
});

test('short break (empty LRC line) never hides a line before it is sung', () => {
  // break flagged by an empty entry, only 1 s of silence
  const s = buildSchedule([L(10, 13, 'a', true), L(13, 16, 'b'), L(17, 20, 'c', true), L(20, 23, 'd')]);
  assert.equal(s.items[2].showFrom, 16);
  assert.equal(s.items[1].hideAt, 16);
  assert.equal(frameState(s, 15.5).slots[1].text, 'b');
  assert.equal(frameState(s, 16.5).slots[0].text, 'c');
});

test('early first line clamps', () => {
  const s = buildSchedule([L(2, 5, 'a', true), L(5, 8, 'b')]);
  assert.equal(s.items[0].showFrom, 0);
  assert.deepEqual(s.countdowns[0], { from: 0, to: 2 });
  assert.equal(frameState(s, 0.5).dots, 2);
});

test('progress', () => {
  const st = frameState(run4(), 6.5);
  assert.deepEqual(st.slots[0], { index: 0, text: 'a', progress: 0.5, sweep: { charIndex: 0, charFraction: 0.5 }, singer: null, label: null, pair: false });
  assert.deepEqual(st.slots[1], { index: 1, text: 'b', progress: 0, sweep: { charIndex: 0, charFraction: 0 }, singer: null, label: null, pair: false });
});

test('frameState is pure in t', () => {
  const s = withBreak();
  const first = frameState(s, 6);
  frameState(s, 30); frameState(s, 15);
  assert.deepEqual(frameState(s, 6), first);
});

test('nothing before showFrom or with an empty schedule', () => {
  assert.deepEqual(frameState(buildSchedule([L(20, 23, 'a', true)]), 1), { slots: [null, null], dots: 0 });
  assert.deepEqual(frameState(buildSchedule([]), 1), { slots: [null, null], dots: 0 });
});

test('sweepPosition skips spaces', () => {
  assert.deepEqual(sweepPosition('ab cd', 0.5), { charIndex: 3, charFraction: 0 });
  assert.deepEqual(sweepPosition('富士山下', 0.375), { charIndex: 1, charFraction: 0.5 });
  assert.deepEqual(sweepPosition('富士山下', 1), { charIndex: 4, charFraction: 0 });
  assert.deepEqual(sweepPosition('富士山下', 0), { charIndex: 0, charFraction: 0 });
});

test('sweepPosition treats a surrogate pair as one character', () => {
  assert.deepEqual(sweepPosition('a𨋢b', 0.5), { charIndex: 1, charFraction: 0.5 });
  const p = sweepPosition('a𨋢b', 0.7);
  assert.equal(p.charIndex, 3);
  assert.ok(Math.abs(p.charFraction - 0.1) < 1e-9);
});

import { sweepAt } from '../src/lyrics/schedule.js';

const wordLine = {
  start: 10, end: 12, text: 'Look at the moon', breakBefore: true,
  words: [
    { start: 10, end: 10.5, from: 0, to: 4 },
    { start: 10.5, end: 11, from: 5, to: 7 },
    { start: 11, end: 11.2, from: 8, to: 11 },
    { start: 11.2, end: 12, from: 12, to: 16 },
  ],
};

test('sweepAt follows word times', () => {
  assert.deepEqual(sweepAt(wordLine, 9), { charIndex: 0, charFraction: 0 });
  // halfway through "Look" (4 chars over 0.5 s)
  assert.deepEqual(sweepAt(wordLine, 10.25), { charIndex: 2, charFraction: 0 });
  // "at" starts at 10.5: everything in "Look" is done, sweep at the start of "at"
  assert.deepEqual(sweepAt(wordLine, 10.5), { charIndex: 5, charFraction: 0 });
  // halfway through "moon" (11.2–12)
  assert.deepEqual(sweepAt(wordLine, 11.6), { charIndex: 14, charFraction: 0 });
  assert.deepEqual(sweepAt(wordLine, 12), { charIndex: 16, charFraction: 0 });
});

test('sweepAt holds between words when a word ends early', () => {
  const line = { start: 0, end: 4, text: 'ab cd', breakBefore: true,
    words: [{ start: 0, end: 1, from: 0, to: 2 }, { start: 3, end: 4, from: 3, to: 5 }] };
  assert.deepEqual(sweepAt(line, 2), { charIndex: 3, charFraction: 0 });
});

test('sweepAt without words spreads time evenly', () => {
  const line = { start: 0, end: 4, text: '富士山下', breakBefore: true, words: null };
  assert.deepEqual(sweepAt(line, 1.5), { charIndex: 1, charFraction: 0.5 });
});

test('frameState slots carry the sweep position', () => {
  const s = buildSchedule([wordLine]);
  assert.deepEqual(frameState(s, 10.25).slots[0].sweep, { charIndex: 2, charFraction: 0 });
});

test("each shown line carries its singer, for the overlay's colour", () => {
  const lines = [{ start: 5, end: 8, text: 'a', singer: 'female' }, { start: 8, end: 11, text: 'b' }];
  const { slots } = frameState(buildSchedule(lines), 6);
  assert.equal(slots[0].singer, 'female');
  assert.equal(slots[1].singer, null);
});


test('a line sung by both at once with different words shows as two lines together, then the next', () => {
  const W = (start, end, from, to, overlap) => ({ start, end, from, to, ...(overlap ? { bracket: true, overlap: true } : {}) });
  const lines = [
    { start: 0, end: 2, text: 'aa', singer: 'male' },
    { start: 2, end: 5, text: 'bc (xy)', singer: 'male', words: [W(2, 3, 0, 1), W(3, 5, 1, 2), W(3, 4, 3, 5, 1), W(4, 5, 5, 7, 1)] },
    { start: 5, end: 7, text: 'dd', singer: 'female' },
  ];
  const s = buildSchedule(lines);
  // while the first line is sung, the pair waits: it needs both places
  assert.equal(frameState(s, 1).slots[1], null);
  const at3 = frameState(s, 3).slots;
  assert.deepEqual(at3.map((x) => x?.text), ['bc', 'xy']);
  assert.ok(at3.every((x) => x.pair));
  assert.deepEqual(at3.map((x) => x.singer), ['male', 'female']);
  assert.deepEqual(at3.map((x) => x.label), ['M', 'F']);
  // after the pair, the next line in the upper place
  const at6 = frameState(s, 6).slots;
  assert.equal(at6[0]?.text, 'dd');
  assert.equal(at6[0].label, 'F');
});

test('a label where the singer changes, not on every line', () => {
  const lines = [['male', 0], ['male', 2], ['female', 4], ['both', 6], [null, 8]]
    .map(([singer, t], k) => ({ start: t, end: t + 2, text: `行${k}`, ...(singer ? { singer } : {}) }));
  const s = buildSchedule(lines);
  const label = (k) => s.items.find((it) => it.index === k).label;
  assert.deepEqual([0, 1, 2, 3, 4].map(label), ['男', null, '女', '合', null]);
});

test('English lyrics get English labels', () => {
  const lines = [['male', 0], ['female', 2], ['both', 4]]
    .map(([singer, t], k) => ({ start: t, end: t + 2, text: `made up line ${k}`, singer }));
  const s = buildSchedule(lines);
  assert.deepEqual(s.items.map((it) => it.label), ['M', 'F', 'Both']);
});

test("a pair doesn't move the lines after it to the other place, or hold them up", () => {
  const W = (start, end, from, to, overlap) => ({ start, end, from, to, ...(overlap ? { bracket: true, overlap: true } : {}) });
  const plain = [
    { start: 0, end: 2, text: 'aa' }, { start: 2, end: 4, text: 'bb' },
    { start: 4, end: 6, text: 'cc (xy)' },
    { start: 6.5, end: 8, text: 'dd' }, { start: 8, end: 10, text: 'ee' },
  ];
  // line 2 becomes a pair once its bracket is timed over it, sung on to 7.2 s
  const paired = plain.map((l, i) => (i === 2 ? { ...l, words: [W(4, 5, 0, 1), W(5, 6, 1, 2), W(5, 6, 3, 5, 1), W(6, 7.2, 5, 7, 1)] } : l));
  const slotOf = (s, k) => s.items.find((it) => it.index === k && !it.pair)?.slot;
  for (const k of [3, 4]) assert.equal(slotOf(buildSchedule(paired), k), slotOf(buildSchedule(plain), k), `line ${k}`);
  // the next line shows by the time it's sung, not after the other part's end
  const next = buildSchedule(paired).items.find((it) => it.index === 3);
  assert.ok(next.showFrom <= 6, `line 3 shows from ${next.showFrom}`);
});

test('a line stays until its last syllable is lit, though its end was trimmed before it', () => {
  // its last syllable sung to 2.3 s, its end trimmed to 2 s (where the next line starts)
  const lines = [
    { start: 0, end: 2, text: 'ab', words: [{ start: 0, end: 1, from: 0, to: 1 }, { start: 1, end: 2.3, from: 1, to: 2 }] },
    { start: 2, end: 4, text: 'cd' }, { start: 4, end: 6, text: 'ef' }, { start: 6, end: 8, text: 'gh' },
  ];
  const s = buildSchedule(lines);
  // between its end and its last syllable's end, the sweep goes on (no jump to the end)
  const at = frameState(s, 2.15).slots[0];
  assert.equal(at?.index, 0);
  assert.ok(at.sweep.charIndex === 1 && at.sweep.charFraction > 0.5 && at.sweep.charFraction < 1, JSON.stringify(at.sweep));
  // fully lit before the line after next takes its place
  assert.equal(frameState(s, 2.35).slots[0]?.sweep.charIndex, 2);
  const next = s.items.find((it) => it.index === 2);
  assert.ok(next.showFrom >= 2.3, `line 2 shows from ${next.showFrom}`);
});

test("a pair's other part stays until it's lit, unless the next line needs its place first", () => {
  const W = (start, end, from, to, overlap) => ({ start, end, from, to, ...(overlap ? { bracket: true, overlap: true } : {}) });
  const lines = (nextAt) => [
    { start: 0, end: 2, text: 'aa' },
    { start: 2, end: 4, text: 'bc (xy)', words: [W(2, 3, 0, 1), W(3, 4, 1, 2), W(3, 4, 3, 5, 1), W(4, 4.6, 5, 7, 1)] },
    { start: nextAt, end: nextAt + 2, text: 'dd' }, { start: nextAt + 2, end: nextAt + 4, text: 'ee' },
  ];
  const other = (s, t) => frameState(s, t).slots.find((x) => x?.pair && x.text === 'xy');
  // room for it: on screen until it's fully lit
  const roomy = buildSchedule(lines(6));
  assert.equal(other(roomy, 4.65)?.sweep.charIndex, 2, 'fully lit at 4.65 s');
  // the next line sung at 5 s takes the main part's place; the other part, sung on longer, is in
  // the place that's needed later, and still finishes as sung
  const tight = buildSchedule(lines(5));
  assert.equal(other(tight, 4.65)?.sweep.charIndex, 2, JSON.stringify(other(tight, 4.65)));
  assert.equal(frameState(tight, 4.55).slots.find((x) => x?.text === 'dd')?.index, 2);
});

import { showTimes } from '../src/lyrics/schedule.js';

test('when each line first appears on screen', () => {
  const lines = [{ start: 5, end: 8, text: 'a' }, { start: 8, end: 11, text: 'b' }, { start: 11, end: 14, text: 'c' }];
  const at = showTimes(lines);
  assert.equal(at.get(0), 1); // 4 s ahead of the first line
  assert.equal(at.get(1), 1);
  assert.equal(at.get(2), 8.15); // when the first is done
});

test('duet singers off: pairs still show together, but no colour or label', () => {
  const W = (start, end, from, to, overlap) => ({ start, end, from, to, ...(overlap ? { bracket: true, overlap: true } : {}) });
  const lines = [
    { start: 0, end: 2, text: 'aa', singer: 'male' },
    { start: 2, end: 5, text: 'bc (xy)', singer: 'male', words: [W(2, 3, 0, 1), W(3, 5, 1, 2), W(3, 4, 3, 5, 1), W(4, 5, 5, 7, 1)] },
  ];
  const s = buildSchedule(lines, { singers: false });
  assert.ok(s.items.every((it) => it.label === null));
  const at3 = frameState(s, 3).slots;
  assert.deepEqual(at3.map((x) => x?.text), ['bc', 'xy']);
  assert.ok(at3.every((x) => x.pair && x.singer === null));
  assert.ok(at3[1].sweep.charIndex >= 0); // the bracketed part lights up as it's sung
});

test('lines nobody sings are left out; the next one sung starts a new run, with its countdown', () => {
  // Just the Two of Us: the lyric file crams chorus lines into a sax solo (made-up lines)
  const lines = [L(5, 8, 'a', true), L(8, 11, 'b'), { ...L(11, 11.3, 'c'), skip: true }, { ...L(11.3, 11.6, 'd'), skip: true }, L(20, 23, 'e')];
  const s = buildSchedule(lines);
  assert.deepEqual(s.items.map((i) => i.index), [0, 1, 4]);
  assert.equal(s.countdowns.length, 2); // before 'a', and before 'e' after the silence
  assert.deepEqual(buildSchedule([{ ...L(1, 2), skip: true }]).items, []);
});
