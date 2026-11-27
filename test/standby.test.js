import { test } from 'node:test';
import assert from 'node:assert/strict';

/** A hidden copy's page, faked: its video, and its audio frames as they're read. */
function fakePage() {
  const video = {
    muted: true, paused: true, currentTime: 0, duration: 200, readyState: 4, playbackRate: 1,
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    addEventListener() {}, removeEventListener() {},
    captureStream() { return { getAudioTracks: () => [{ stop() {} }] }; },
  };
  const doc = {
    location: { href: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' },
    querySelector: () => video, getElementById: () => ({ classList: { contains: () => false } }),
    addEventListener() {}, removeEventListener() {},
  };
  const iframe = { contentDocument: doc, remove() {} };
  globalThis.document = { createElement: () => iframe };
  // each read gives 0.1 s of sound and moves the video on by as much
  globalThis.MediaStreamTrackProcessor = class {
    constructor() {
      this.readable = { getReader: () => ({
        read: async () => {
          await new Promise((r) => setTimeout(r, 1));
          if (!video.paused) video.currentTime += 0.1;
          return { done: false, value: { sampleRate: 1000, numberOfFrames: 100, numberOfChannels: 2, copyTo(dst) { dst.fill(0.1); }, close() {} } };
        },
        cancel: async () => {},
      }) };
    }
  };
  return { video, player: { appendChild() {} } };
}

test("a capture stopped by a skip leaves the copy to the next song's look-ahead", async () => {
  const { video, player } = fakePage();
  const { Standby } = await import(`../src/content/standby.js?${Math.random()}`);
  const sb = new Standby(player, 'aaaaaaaaaaa');
  await new Promise((r) => setTimeout(r, 250)); // its tick: loaded, paused at the start
  assert.equal(sb.status().ready, true);
  const capturing = sb.capture(5);
  await new Promise((r) => setTimeout(r, 30));
  // the skip: handed over, and the new song's look-ahead plays it from 2 s
  const copy = sb.takeOver();
  video.currentTime = 2;
  video.muted = false;
  copy.video.play();
  assert.equal(await capturing, null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(video.paused, false, 'still playing');
  assert.ok(video.currentTime >= 2, 'not rewound');
  assert.equal(video.muted, false, 'not muted');
  sb.destroy();
});

test('a capture that finishes gets the start and waits at it again', async () => {
  const { video, player } = fakePage();
  const { Standby } = await import(`../src/content/standby.js?${Math.random()}`);
  const sb = new Standby(player, 'aaaaaaaaaaa');
  await new Promise((r) => setTimeout(r, 250));
  const got = await sb.capture(1);
  assert.ok(got && got.rate === 1000 && Math.abs(got.left.length - 1000) <= 100, `got ${got?.left.length}`);
  assert.equal(video.paused, true);
  assert.equal(video.currentTime, 0);
  sb.destroy();
});
