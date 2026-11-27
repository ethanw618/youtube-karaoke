import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialLookahead, lookaheadStep } from '../src/content/lookahead-core.js';

const L = 10;
const D = 200; // video duration
const vis = (t, o = {}) => ({ t, paused: false, ad: false, ...o });
const hid = (t, o = {}) => ({ t, paused: false, ad: false, ended: false, duration: D, error: null, ...o });
const types = (actions) => actions.map((a) => (a.type === 'audio' ? `audio:${a.op}=${a.value}` : a.type));
const find = (actions, type) => actions.find((a) => a.type === type);
const has = (actions, t) => types(actions).includes(t);
const sec = (s) => s * 1000;

function startAt(T, now = 0) {
  return lookaheadStep(initialLookahead(), { kind: 'start', L, now, visible: vis(T), hidden: hid(0) });
}
const tick = (state, visible, hidden, now) => lookaheadStep(state, { kind: 'tick', L, now, visible, hidden });

function running(T = 30) {
  let { state } = startAt(T);
  ({ state } = tick(state, vis(T, { paused: true }), hid(T + L), sec(10)));
  assert.equal(state.phase, 'running');
  return state;
}

test('start: pause+mute+dim visible, flush, route engine, seek hidden to T, play hidden, countdown 10', () => {
  const { state, actions } = startAt(42);
  assert.equal(state.phase, 'priming');
  assert.deepEqual(types(actions), [
    'pauseVisible', 'muteVisible', 'dimVisible', 'audio:route=engine', 'audio:hold=false', 'audio:flush=undefined',
    'seekHidden', 'playHidden', 'countdown',
  ]);
  assert.equal(find(actions, 'muteVisible').on, true);
  assert.equal(find(actions, 'seekHidden').t, 42);
  assert.equal(find(actions, 'countdown').seconds, 10);
});

test('priming completes when hidden.t ≥ T + L → playVisible aligned to the hidden copy, countdown null, dim off', () => {
  const { state } = startAt(42);
  const r = tick(state, vis(42, { paused: true }), hid(52.2), sec(10.2));
  assert.equal(r.state.phase, 'running');
  assert.deepEqual(types(r.actions), ['playVisible', 'dimVisible', 'countdown']);
  assert.ok(Math.abs(find(r.actions, 'playVisible').at - 42.2) < 1e-9);
  assert.equal(find(r.actions, 'dimVisible').on, false);
  assert.equal(find(r.actions, 'countdown').seconds, null);
});

test('completion also needs L of wall time since the flush', () => {
  const { state } = startAt(42, sec(100));
  const r = tick(state, vis(42, { paused: true }), hid(52), sec(103)); // hidden jumped ahead
  assert.notEqual(r.state.phase, 'running');
});

test('countdown counts down: hidden at T+6.2 → countdown 4', () => {
  const { state } = startAt(42);
  const r = tick(state, vis(42, { paused: true }), hid(48.2), sec(6.2));
  assert.equal(find(r.actions, 'countdown').seconds, 4);
  const r2 = tick(r.state, vis(42, { paused: true }), hid(48.3), sec(6.3));
  assert.equal(find(r2.actions, 'countdown'), undefined);
});

test('user pressing play during priming is undone', () => {
  const { state } = startAt(42);
  const r = tick(state, vis(42.1), hid(45), sec(3));
  assert.ok(has(r.actions, 'pauseVisible'));
});

test('hidden copy far from primeAt (seek lost or overridden) is re-sought and flushed', () => {
  const { state } = startAt(130);
  const r = tick(state, vis(130, { paused: true }), hid(5), sec(1));
  assert.equal(find(r.actions, 'seekHidden').t, 130);
  assert.ok(has(r.actions, 'audio:flush=undefined'));
  // a seek that lands past the target is caught too
  const r2 = tick(r.state, vis(130, { paused: true }), hid(150), sec(2));
  assert.equal(find(r2.actions, 'seekHidden').t, 130);
});

test('priming that makes no progress for 10 s falls back (autoplay blocked)', () => {
  let { state } = startAt(42);
  let r;
  for (let s = 0; s <= 11; s++) {
    r = tick(state, vis(42, { paused: true }), hid(42, { paused: true }), sec(s));
    state = r.state;
  }
  assert.equal(state.phase, 'failed');
  assert.ok(find(r.actions, 'fallback'));
});

test('drift is corrected on the muted visible video (never the audio): err 0.1 → visibleRate 1.02', () => {
  const s = running();
  const r = tick(s, vis(35), hid(45.1), sec(15));
  assert.equal(find(r.actions, 'visibleRate').rate, 1.02);
  assert.equal(find(r.actions, 'hiddenRate'), undefined);
  const r2 = tick(r.state, vis(35.5), hid(45.6), sec(15.5));
  assert.equal(find(r2.actions, 'visibleRate'), undefined); // unchanged → no action
  const r3 = tick(r2.state, vis(36), hid(46.02), sec(16));
  assert.equal(find(r3.actions, 'visibleRate').rate, 1);
  const r4 = tick(running(), vis(36), hid(45.95), sec(16));
  assert.equal(find(r4.actions, 'visibleRate').rate, 0.98);
});

test('re-priming resets the visible rate', () => {
  const r = tick(running(), vis(35), hid(45.1), sec(15));
  const p = lookaheadStep(r.state, { kind: 'seeked', seekTo: 80, L, now: sec(16), visible: vis(80), hidden: hid(45) });
  assert.equal(find(p.actions, 'visibleRate').rate, 1);
});

test('running drift large (1.5 s) → re-prime at visible.t', () => {
  const r = tick(running(), vis(35), hid(46.5), sec(15));
  assert.equal(r.state.phase, 'priming');
  assert.equal(r.state.primeAt, 35);
  assert.equal(find(r.actions, 'seekHidden').t, 35);
});

test('hidden reaching the end lets the visible play out (no re-prime, no cut)', () => {
  let s = running(185);
  let r = tick(s, vis(190), hid(D, { ended: true, paused: true }), sec(15));
  assert.deepEqual(r.actions, []);
  r = tick(r.state, vis(195), hid(D, { ended: true, paused: true }), sec(20));
  assert.deepEqual(r.actions, []);
  assert.equal(r.state.phase, 'running');
});

test('priming near the end completes on wall-clock time', () => {
  let { state } = startAt(195, 0);
  let r = tick(state, vis(195, { paused: true }), hid(198), sec(3));
  assert.equal(r.state.phase, 'priming');
  r = tick(r.state, vis(195, { paused: true }), hid(D, { ended: true, paused: true }), sec(5));
  assert.equal(r.state.phase, 'priming');
  assert.ok(!has(r.actions, 'playHidden'), 'must not restart an ended hidden copy');
  r = tick(r.state, vis(195, { paused: true }), hid(D, { ended: true, paused: true }), sec(10.1));
  assert.equal(r.state.phase, 'running');
  assert.ok(has(r.actions, 'playVisible'));
});

test('user pause → audio hold true then pauseHidden; resume → playHidden then hold false', () => {
  const p = tick(running(), vis(35, { paused: true }), hid(45), sec(15));
  assert.equal(p.state.phase, 'paused');
  assert.deepEqual(types(p.actions), ['audio:hold=true', 'pauseHidden']);
  const r = tick(p.state, vis(35), hid(45, { paused: true }), sec(16));
  assert.equal(r.state.phase, 'running');
  assert.deepEqual(types(r.actions), ['playHidden', 'audio:hold=false']);
});

test('user seek during priming re-primes at the new time', () => {
  const { state } = startAt(42);
  const r = lookaheadStep(state, { kind: 'seeked', seekTo: 100, L, now: sec(3), visible: vis(100, { paused: true }), hidden: hid(47) });
  assert.equal(r.state.primeAt, 100);
  assert.equal(find(r.actions, 'seekHidden').t, 100);
  assert.equal(find(r.actions, 'countdown').seconds, 10);
});

test('user seek while running re-primes', () => {
  const r = lookaheadStep(running(), { kind: 'seeked', seekTo: 80, L, now: sec(20), visible: vis(80), hidden: hid(45) });
  assert.equal(r.state.phase, 'priming');
  assert.ok(has(r.actions, 'audio:flush=undefined'));
});

test('seek while paused primes, then stays paused (no surprise playback)', () => {
  const p = tick(running(), vis(35, { paused: true }), hid(45), sec(15));
  let r = lookaheadStep(p.state, { kind: 'seeked', seekTo: 80, L, now: sec(16), visible: vis(80, { paused: true }), hidden: hid(45, { paused: true }) });
  assert.equal(r.state.phase, 'priming');
  r = tick(r.state, vis(80, { paused: true }), hid(90.1), sec(26.2));
  assert.equal(r.state.phase, 'paused');
  assert.ok(!has(r.actions, 'playVisible'));
  assert.ok(has(r.actions, 'audio:hold=true'));
  assert.ok(has(r.actions, 'pauseHidden'));
});

test('hidden ad mid-song holds the pipeline and waits, without touching the ad', () => {
  const r = tick(running(), vis(35), hid(3, { ad: true }), sec(15));
  assert.equal(r.state.phase, 'priming');
  assert.ok(has(r.actions, 'pauseVisible'));
  assert.ok(has(r.actions, 'audio:hold=true'));
  assert.ok(!has(r.actions, 'seekHidden') && !has(r.actions, 'playHidden'));
  assert.equal(find(r.actions, 'countdown').waiting, 'ad');
  // a long ad: still held, nothing else
  const w = tick(r.state, vis(35, { paused: true }), hid(25, { ad: true }), sec(40));
  assert.deepEqual(w.actions, []);
  // ad over: priming again at the same spot
  const a = tick(w.state, vis(35, { paused: true }), hid(0), sec(41));
  assert.equal(find(a.actions, 'seekHidden').t, 35);
  assert.ok(has(a.actions, 'audio:hold=false'));
  assert.ok(has(a.actions, 'audio:flush=undefined'));
});

test('hidden ad during priming holds the pipeline', () => {
  const { state } = startAt(42);
  const r = tick(state, vis(42, { paused: true }), hid(5, { ad: true }), sec(1));
  assert.ok(has(r.actions, 'audio:hold=true'));
  assert.ok(!has(r.actions, 'seekHidden'));
});

test('visible ad → pauseHidden, route direct, mute off; after ad → priming', () => {
  const r = tick(running(), vis(0, { ad: true }), hid(45), sec(15));
  assert.equal(r.state.phase, 'visibleAd');
  assert.deepEqual(types(r.actions), ['pauseHidden', 'audio:route=direct', 'muteVisible']);
  assert.equal(find(r.actions, 'muteVisible').on, false);
  const a = tick(r.state, vis(35), hid(45, { paused: true }), sec(30));
  assert.equal(a.state.phase, 'priming');
  assert.equal(a.state.primeAt, 35);
});

test('hidden error in any phase → fallback with reason, mute off, dim off, countdown null, playVisible if priming', () => {
  const { state } = startAt(42);
  const r = tick(state, vis(42, { paused: true }), hid(0, { error: 'embedding disabled' }), sec(1));
  assert.equal(r.state.phase, 'failed');
  assert.equal(find(r.actions, 'fallback').reason, 'embedding disabled');
  assert.equal(find(r.actions, 'muteVisible').on, false);
  assert.equal(find(r.actions, 'dimVisible').on, false);
  assert.equal(find(r.actions, 'countdown').seconds, null);
  assert.ok(has(r.actions, 'playVisible'));
  const r2 = tick(running(), vis(35), hid(45, { error: 'x' }), sec(15));
  assert.ok(!has(r2.actions, 'playVisible'));
});

test('stop → pauseHidden, mute off, dim off, route engine, hold off, countdown null', () => {
  const r = lookaheadStep(running(), { kind: 'stop', L });
  assert.equal(r.state.phase, 'off');
  assert.deepEqual(types(r.actions), ['pauseHidden', 'muteVisible', 'dimVisible', 'audio:route=engine', 'audio:hold=false', 'countdown']);
});

test('stop during priming plays the visible video again', () => {
  const { state } = startAt(42);
  const r = lookaheadStep(state, { kind: 'stop', L });
  assert.ok(has(r.actions, 'playVisible'));
});

// ---------- the song queue: feeding the next song, handover, adoption ----------

const NEXT = 'bbbbbbbbbbb';
const nextReady = (o = {}) => ({ id: NEXT, ready: true, feeding: false, ...o });
const tickN = (state, visible, hidden, now, next) => lookaheadStep(state, { kind: 'tick', L, now, visible, hidden, next });

test('queue: the next song feeds the pipeline once this song\'s hidden copy has ended', () => {
  const s = running();
  // still playing: nothing for the next song yet
  assert.ok(!has(tickN(s, vis(150), hid(160), sec(130), nextReady()).actions, 'feedNext'));
  const r = tickN(s, vis(191), hid(D, { ended: true, paused: true }), sec(170), nextReady());
  assert.deepEqual(types(r.actions), ['feedNext']);
  assert.equal(r.state.nextFedId, NEXT);
  // only once
  const again = tickN(r.state, vis(192), hid(D, { ended: true, paused: true }), sec(171), nextReady({ feeding: true }));
  assert.deepEqual(again.actions, []);
});

test('queue: a next song still loading (or its ad playing) is not fed', () => {
  const r = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady({ ready: false }));
  assert.ok(!has(r.actions, 'feedNext'));
  assert.equal(r.state.nextFedId, null);
});

test('queue: a different next song chosen after feeding began is not fed (it gets a countdown)', () => {
  const fed = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady()).state;
  const r = tickN(fed, vis(192), hid(D, { ended: true }), sec(171), { id: 'ccccccccccc', ready: true, feeding: false });
  assert.deepEqual(r.actions, []);
});

test('queue: pausing near the end pauses the next song too, and resuming feeds it again', () => {
  const fed = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady()).state;
  const p = tickN(fed, vis(193, { paused: true }), hid(D, { ended: true }), sec(172), nextReady({ feeding: true }));
  assert.equal(p.state.phase, 'paused');
  assert.ok(has(p.actions, 'audio:hold=true') && has(p.actions, 'pauseNext'));
  const res = tickN(p.state, vis(193), hid(D, { ended: true }), sec(180), nextReady({ feeding: false }));
  assert.equal(res.state.phase, 'running');
  assert.deepEqual(types(res.actions), ['audio:hold=false', 'feedNext']);
});

test('queue: seeking back after the next song was fed starts it over (the flush dropped it)', () => {
  const fed = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady()).state;
  const r = lookaheadStep(fed, { kind: 'seeked', seekTo: 60, L, now: sec(172), visible: vis(60), hidden: hid(D, { ended: true }) });
  assert.ok(has(r.actions, 'audio:flush=undefined') && has(r.actions, 'resetNext'));
  assert.equal(r.state.nextFedId, null);
});

test('queue: a fallback to Classic stops the fed next song (no delay to hide it)', () => {
  const fed = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady()).state;
  const r = tickN(fed, vis(192), hid(D, { error: 'x' }), sec(171), nextReady({ feeding: true }));
  assert.ok(has(r.actions, 'resetNext'));
});

test('queue: a visible ad near the end pauses the fed next song (the tab is heard directly)', () => {
  const fed = tickN(running(), vis(191), hid(D, { ended: true }), sec(170), nextReady()).state;
  const r = tickN(fed, vis(0, { ad: true }), hid(D, { ended: true }), sec(171), nextReady({ feeding: true }));
  assert.ok(has(r.actions, 'pauseNext'));
});

test('queue: stop with handover holds the pipeline with the next song paused (no unmute, no route change)', () => {
  const r = lookaheadStep(running(), { kind: 'stop', L, handover: true });
  assert.equal(r.state.phase, 'off');
  assert.deepEqual(types(r.actions), ['pauseNext', 'audio:hold=true', 'pauseHidden', 'countdown']);
});

test('queue: adopting a copy fed ~L s carries on priming: no flush or seek, starts at once', () => {
  const now = sec(500);
  const a = lookaheadStep(initialLookahead(), { kind: 'adopt', L, now, fedMs: 9800, startT: 0,
    visible: vis(0, { paused: true }), hidden: hid(9.8, { paused: true }) });
  assert.equal(a.state.phase, 'priming');
  assert.deepEqual(types(a.actions), ['pauseVisible', 'muteVisible', 'dimVisible', 'audio:route=engine', 'audio:hold=false', 'playHidden']);
  assert.ok(!has(a.actions, 'audio:flush=undefined') && !has(a.actions, 'seekHidden'));
  // the last 0.2 s: no "ready… 1" flash
  const w = tick(a.state, vis(0, { paused: true }), hid(9.9), now + 100);
  assert.ok(!has(w.actions, 'countdown'));
  const r = tick(w.state, vis(0, { paused: true }), hid(10.05), now + 250);
  assert.equal(r.state.phase, 'running');
  assert.ok(Math.abs(find(r.actions, 'playVisible').at - 0.05) < 1e-9);
});

test('queue: adopting a copy fed only part of L counts down the rest', () => {
  const now = sec(500);
  const a = lookaheadStep(initialLookahead(), { kind: 'adopt', L, now, fedMs: 4000, startT: 0,
    visible: vis(0, { paused: true }), hidden: hid(4, { paused: true }) });
  assert.equal(find(a.actions, 'countdown').seconds, 6);
  assert.notEqual(tick(a.state, vis(0, { paused: true }), hid(6), now + 2000).state.phase, 'running');
  const r = tick(a.state, vis(0, { paused: true }), hid(10.1), now + 6100);
  assert.equal(r.state.phase, 'running');
});

test('queue: adopting a copy that was never fed (skipped to) primes from its start', () => {
  const a = lookaheadStep(initialLookahead(), { kind: 'adopt', L, now: 0, fedMs: 0, startT: 0,
    visible: vis(0), hidden: hid(0, { paused: true }) });
  assert.ok(has(a.actions, 'audio:flush=undefined'));
  assert.equal(find(a.actions, 'seekHidden').t, 0);
  assert.equal(find(a.actions, 'countdown').seconds, L);
});
