import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLyricsfile, linesFromLyricsfile } from '../src/lyrics/lyricsfile.js';

// Same shape as LRCLIB's `lyricsfile` field (made-up lyrics).
const SAMPLE = `version: '1.0'
metadata:
  title: Demo
  artist: Someone
  duration_ms: 200000
  instrumental: false
lines:
- text: Look at the moon
  start_ms: 10000
  end_ms: 12000
  words:
  - text: 'Look '
    start_ms: 10000
  - text: 'at '
    start_ms: 10500
  - text: 'the '
    start_ms: 11000
  - text: moon
    start_ms: 11200
- text: 晚風吹過 舊街
  start_ms: 13000
  end_ms: 16000
  words:
  - text: '晚風吹過 '
    start_ms: 13000
  - text: 舊街
    start_ms: 15000
- text: 'it''s me'
  start_ms: 30000
  end_ms: 32000
`;

test('parseLyricsfile reads lines, words, and quoted text', () => {
  const p = parseLyricsfile(SAMPLE);
  assert.equal(p.lines.length, 3);
  assert.deepEqual(p.lines[0], {
    text: 'Look at the moon', startMs: 10000, endMs: 12000,
    words: [
      { text: 'Look ', startMs: 10000, endMs: null },
      { text: 'at ', startMs: 10500, endMs: null },
      { text: 'the ', startMs: 11000, endMs: null },
      { text: 'moon', startMs: 11200, endMs: null },
    ],
  });
  assert.equal(p.lines[2].text, "it's me");
  assert.deepEqual(p.lines[2].words, []);
});

test('parseLyricsfile handles double-quoted and word end_ms', () => {
  const p = parseLyricsfile(`lines:
- text: "say \\"hi\\""
  start_ms: 1000
  end_ms: 2000
  words:
  - text: "say "
    start_ms: 1000
    end_ms: 1400
`);
  assert.equal(p.lines[0].text, 'say "hi"');
  assert.deepEqual(p.lines[0].words[0], { text: 'say ', startMs: 1000, endMs: 1400 });
});

test('parseLyricsfile returns no lines for garbage', () => {
  assert.deepEqual(parseLyricsfile('not yaml at all').lines, []);
  assert.deepEqual(parseLyricsfile('').lines, []);
});

test('linesFromLyricsfile: real line ends, breaks, and word char ranges', () => {
  const lines = linesFromLyricsfile(parseLyricsfile(SAMPLE));
  assert.deepEqual(lines.map(l => [l.text, l.start, l.end, l.breakBefore]), [
    ['Look at the moon', 10, 12, true],
    ['晚風吹過 舊街', 13, 16, false],
    ["it's me", 30, 32, true],
  ]);
  assert.deepEqual(lines[0].words, [
    { start: 10, end: 10.5, from: 0, to: 4 },
    { start: 10.5, end: 11, from: 5, to: 7 },
    { start: 11, end: 11.2, from: 8, to: 11 },
    { start: 11.2, end: 12, from: 12, to: 16 },
  ]);
  assert.deepEqual(lines[1].words, [
    { start: 13, end: 15, from: 0, to: 4 },
    { start: 15, end: 16, from: 5, to: 7 },
  ]);
  assert.equal(lines[2].words, null);
});

test('words that do not match the line text are dropped (even sweep instead)', () => {
  const lines = linesFromLyricsfile({ lines: [
    { text: 'abc', startMs: 0, endMs: 1000, words: [{ text: 'xyz', startMs: 0, endMs: null }] },
  ] });
  assert.equal(lines[0].words, null);
});

test('word timing that cannot be real is dropped: the line sweeps evenly instead', () => {
  const yaml = `lines:
- text: We always walk along the river after dark
  start_ms: 6210
  end_ms: 15106
  words:
  - text: 'We '
    start_ms: 6210
  - text: 'always '
    start_ms: 13087
  - text: 'walk '
    start_ms: 13204
  - text: 'along the river after dark'
    start_ms: 13287
- text: We only stay because the night is warm
  start_ms: 16470
  end_ms: 17221
  words:
  - text: 'We '
    start_ms: 16470
  - text: 'only '
    start_ms: 16504
  - text: 'stay '
    start_ms: 16529
  - text: 'because the night is warm'
    start_ms: 16554
- text: We know the morning comes to take us home
  start_ms: 19300
  end_ms: 21068
  words:
  - text: 'We '
    start_ms: 19300
  - text: 'know '
    start_ms: 19600
  - text: 'the morning comes '
    start_ms: 20000
  - text: 'to take us home'
    start_ms: 20800
- text: Next
  start_ms: 22790
  end_ms: 25226
`;
  const lines = linesFromLyricsfile(parseLyricsfile(yaml));
  assert.equal(lines[0].words, null); // "We" held 6.9 s
  assert.equal(lines[1].words, null); // a 2.8 s line's words all within 0.1 s
  assert.equal(lines[2].words.length, 4); // plausible: kept
});

test('word timing faster than anyone sings is replaced by an even sweep', () => {
  // This Is America: one word held 0.66 s, then four more within 0.3 s (made-up words)
  const yaml = `lines:
- text: Hey, hey, hey, come on now
  start_ms: 7000
  end_ms: 8020
  words:
  - text: 'Hey, '
    start_ms: 7000
  - text: 'hey, '
    start_ms: 7660
  - text: 'hey, '
    start_ms: 7700
  - text: 'come '
    start_ms: 7770
  - text: 'on '
    start_ms: 7890
  - text: 'now'
    start_ms: 7930
- text: Running down the river in the rain
  start_ms: 9000
  end_ms: 11000
  words:
  - text: 'Running '
    start_ms: 9000
  - text: 'down '
    start_ms: 9400
  - text: 'the '
    start_ms: 9620
  - text: 'river '
    start_ms: 9680
  - text: 'in '
    start_ms: 10100
  - text: 'the '
    start_ms: 10250
  - text: 'rain'
    start_ms: 10400
- text: 夜空下的光在
  start_ms: 12000
  end_ms: 14000
  words:
  - text: '夜空下的'
    start_ms: 12000
  - text: '光'
    start_ms: 12100
  - text: '在'
    start_ms: 12800
`;
  const lines = linesFromLyricsfile(parseLyricsfile(yaml));
  assert.equal(lines[0].words, null);
  assert.equal(lines[1].words.length, 7); // one quick "the" (0.06 s) is fine
  assert.equal(lines[2].words, null); // four characters within 0.1 s
});
