import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLrc, buildLines } from '../src/lyrics/lrc.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('parses mm:ss.xx, mm:ss, mm:ss.xxx', () => {
  const e = parseLrc('[00:12.34]a\n[01:02]b\n[00:01.500]c');
  assert.deepEqual(e.map(x => x.text), ['c', 'a', 'b']);
  near(e[0].time, 1.5); near(e[1].time, 12.34); near(e[2].time, 62);
});

test('multiple timestamps on one line', () => {
  const e = parseLrc('[00:10.00][00:30.00]chorus');
  assert.deepEqual(e, [{ time: 10, text: 'chorus' }, { time: 30, text: 'chorus' }]);
});

test('unsorted input comes out sorted', () => {
  const e = parseLrc('[00:30.00]b\n[00:10.00]a\n[00:20.00]m');
  assert.deepEqual(e.map(x => x.text), ['a', 'm', 'b']);
});

test('metadata tags ignored', () => {
  assert.deepEqual(parseLrc('[ar:x]\n[ti:y]\n[length:3:00]\n[00:01.00]a'), [{ time: 1, text: 'a' }]);
});

test('offset tag applied', () => {
  near(parseLrc('[offset:+500]\n[00:10.00]a')[0].time, 9.5);
});

test('empty lines kept', () => {
  assert.deepEqual(parseLrc('[00:20.00]'), [{ time: 20, text: '' }]);
});

test('buildLines end = next entry', () => {
  const lines = buildLines([{ time: 0, text: 'a' }, { time: 3, text: 'b' }]);
  assert.equal(lines[0].end, 3);
});

test('buildLines caps at 8s', () => {
  const lines = buildLines([{ time: 0, text: 'a' }, { time: 20, text: 'b' }]);
  assert.equal(lines[0].end, 8);
});

test('buildLines drops empty entries and the last line gets the cap', () => {
  const lines = buildLines([{ time: 0, text: 'a' }, { time: 2, text: '' }, { time: 30, text: 'b' }]);
  assert.deepEqual(lines.map(l => [l.text, l.start, l.end]), [['a', 0, 2], ['b', 30, 38]]);
});

test('breakBefore', () => {
  const lines = buildLines([
    { time: 0, text: 'first' },
    { time: 3, text: 'normal' },
    { time: 6, text: '' },
    { time: 7, text: 'after empty' },
    { time: 9, text: 'x' },
    { time: 30, text: 'after gap' },
  ]);
  assert.deepEqual(lines.map(l => l.breakBefore), [true, false, true, false, true]);
});

test('bilingual LRC: a second line with the same timestamp is dropped', () => {
  const lines = buildLines(parseLrc('[00:10.00]中文一\n[00:10.00]Eng one\n[00:14.00]中文二\n[00:14.00]Eng two'));
  assert.deepEqual(lines.map(l => [l.text, l.start, l.end]), [['中文一', 10, 14], ['中文二', 14, 22]]);
});
