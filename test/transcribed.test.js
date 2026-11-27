import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transcriptLines, TranscribedLyrics } from '../src/lyrics/transcribed.js';

const near = (a, b) => Math.abs(a - b) < 1e-6;

test('a transcript splits at punctuation and shares the sung span by length', () => {
  const out = transcriptLines('Hello there, how are you?', 10, 15);
  assert.deepEqual(out.map((l) => l.text), ['Hello there,', 'how are you?']);
  assert.equal(out[0].start, 10);
  assert.equal(out[1].end, 15);
  // visible characters: "Hello there," 11, "how are you?" 10 → boundary at 10 + 5 × 11/21
  assert.ok(near(out[0].end, 10 + (5 * 11) / 21), String(out[0].end));
  assert.ok(near(out[1].start, out[0].end));
  assert.ok(out.every((l) => l.breakBefore === false));
});

test('long text without punctuation splits at word boundaries, at most 40 characters', () => {
  const text = 'we were walking down the road and talking about the things we never said to anyone';
  const out = transcriptLines(text, 0, 8);
  assert.ok(out.length >= 3);
  assert.ok(out.every((l) => l.text.length <= 40), JSON.stringify(out.map((l) => l.text)));
  assert.equal(out.map((l) => l.text).join(' '), text);
});

test('Chinese transcripts split at ，。', () => {
  const out = transcriptLines('今天晚上，我們一起走', 0, 4);
  assert.deepEqual(out.map((l) => l.text), ['今天晚上，', '我們一起走']);
});

test('noise transcripts add nothing', () => {
  for (const t of ['[Music]', '(instrumental)', '♪', '  ', '♪ ♪', '[Music] (applause)']) {
    assert.deepEqual(transcriptLines(t, 0, 5), [], t);
  }
  // noise around words is dropped, the words kept
  assert.deepEqual(transcriptLines('[Music] hold my hand', 0, 5).map((l) => l.text), ['hold my hand']);
});

test('the same chunk transcribed again adds no lines', () => {
  const tl = new TranscribedLyrics();
  assert.equal(tl.add({ t1: 10, t2: 15, text: 'Hello there, how are you?' }).length, 2);
  assert.deepEqual(tl.add({ t1: 10.2, t2: 15.1, text: 'Hello there how are you' }), []);
  assert.equal(tl.lines.length, 2);
});

test('lines stay in time order when an earlier chunk is transcribed later', () => {
  const tl = new TranscribedLyrics();
  tl.add({ t1: 20, t2: 25, text: 'later line' });
  const added = tl.add({ t1: 10, t2: 15, text: 'earlier line' });
  assert.deepEqual(added.map((l) => l.text), ['earlier line']);
  assert.deepEqual(tl.lines.map((l) => l.text), ['earlier line', 'later line']);
});

test('a chunk transcribed again from a different start after a seek adds no lines', () => {
  const tl = new TranscribedLyrics();
  tl.add({ t1: 1, t2: 5.8, text: 'first line here' });
  tl.add({ t1: 6, t2: 11, text: 'second line here' });
  assert.deepEqual(tl.add({ t1: 3.6, t2: 8.3, text: 'line here second line' }), []);
  assert.equal(tl.lines.length, 2);
  // a chunk that only touches what's covered is new singing
  assert.equal(tl.add({ t1: 10.6, t2: 16, text: 'third line' }).length, 1);
});

test('dots and decimals are not line breaks of their own', () => {
  assert.deepEqual(transcriptLines('Oh... yeah', 0, 2).map((l) => l.text), ['Oh...', 'yeah']);
  assert.deepEqual(transcriptLines('It cost 3.50 today', 0, 2).map((l) => l.text), ['It cost 3.50 today']);
  assert.deepEqual(transcriptLines('... la la', 0, 2).map((l) => l.text), ['... la la']);
});
