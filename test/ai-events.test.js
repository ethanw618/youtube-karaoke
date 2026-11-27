import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AiEvents } from '../src/content/ai-events.js';
import { buildSyncReport } from '../src/content/sync-report.js';

test('the startup timeline keeps each "once" event the first time only', () => {
  const ev = new AiEvents();
  ev.add(0.71234, 'model', 'loading');
  ev.once('timed:0', 13.456, 'timed', 0);
  ev.once('timed:0', 15, 'timed', 0); // timed again later: not a new event
  ev.add(14.2, 'model', 'ready');
  assert.deepEqual(ev.list(), [[0.71, 'model', 'loading'], [13.46, 'timed', 0], [14.2, 'model', 'ready']]);
});

test('the timeline keeps the earliest events when full (the start is what it is for)', () => {
  const ev = new AiEvents(3);
  for (let i = 0; i < 5; i++) ev.add(i, 'emis', i);
  assert.deepEqual(ev.list().map((e) => e[2]), [0, 1, 2]);
  ev.clear();
  assert.deepEqual(ev.list(), []);
  ev.once('x', 1, 'show');
  assert.equal(ev.list().length, 1); // clear also forgets the "once" keys
});

test('the sync report carries the timeline', () => {
  const ev = new AiEvents();
  ev.add(2, 'race', 'alt', -2.1, 5, -1.4, 5);
  const r = buildSyncReport({ lines: [], sync: null, estimate: null, events: ev.list() });
  assert.deepEqual(r.aiEvents, [[2, 'race', 'alt', -2.1, 5, -1.4, 5]]);
});
