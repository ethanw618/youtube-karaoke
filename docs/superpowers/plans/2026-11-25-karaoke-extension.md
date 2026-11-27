# YouTube Karaoke Chrome Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Chrome extension that turns a YouTube music video into karaoke: vocals removed from the tab audio, the mic played back with reverb, and HK-style lyrics drawn over the video.

**Architecture:** A service worker toggles karaoke per tab, starts tab capture, and fetches lyrics from LRCLIB. An offscreen document owns the Web Audio graph: tab audio → engine-host AudioWorklet (inline engine, or buffered engine in a Worker) → speakers; mic → gain → dry + convolver reverb → speakers. A content script on youtube.com draws the lyric overlay and control panel inside `#movie_player`. All logic that can be pure (lyrics, schedule, DSP, buffering) lives in plain ES modules tested with Node.

**Tech Stack:** Chrome Manifest V3, plain JavaScript ES modules (no build step, no npm dependencies), Web Audio (AudioWorklet, ConvolverNode), Node 25 built-in test runner (`node --test`).

**Spec:** `docs/specs/2026-11-25-karaoke-extension-design.md`

## Global Constraints

- Manifest V3, loadable with "Load unpacked"; no build step, no npm dependencies.
- Only youtube.com watch pages (`https://www.youtube.com/watch?v=…`).
- No audio leaves the computer; the only network call is LRCLIB with song-title text.
- Mic `getUserMedia` constraints: `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false`.
- `AudioContext({ latencyHint: "interactive" })`.
- Classic engine: crossover ~150 Hz; mono when L/R correlation > 0.98 for ~3 s of sound.
- Lyrics: break = empty LRC line or ≥ 5 s between a line's end and the next start; line end = next entry's time, capped at 8 s; lines show 4 s early after a break with 4 countdown dots, last line held 1 s then cleared; alternation restarts upper-left after a break.
- Lyric pick: prefer video 0–90 s longer than track, then closest duration; flag "may not match" otherwise.
- Offset buttons ±0.5 s and reset; offset and lyrics choice remembered per video ID.
- One karaoke tab at a time; reload / leaving youtube.com / closing tab / icon click → off; non-watch page in the karaoke tab → overlay hidden, mic muted, audio unprocessed.
- Fonts: `"PingFang HK", "Microsoft JhengHei", sans-serif`, bold.
- Commits: one per task, messages in `type: summary` form.

## Review Focus

1. **Seeking backwards / scrubbing** — the overlay must show the right lines at any time, with no state carried from earlier frames. Pinned by `frameState is pure in t` (Task 4).
2. **Messy LRC files** — unsorted timestamps, several timestamps on one line, metadata tags, an `[offset:]` tag. Pinned by the parse tests (Task 2).
3. **Ads before or during the video** — the overlay must hide while an ad plays, or lyrics run against the ad's clock. Pinned by `isAdShowing` (Task 9).
4. **Titles with no artist separator, or only CJK brackets** (`【MV】`, `《歌名》`) — there must still be a usable search query. Pinned by the title tests (Task 1).
5. **Lines too long for the player width** — text must shrink to fit, not run off the edge. Pinned by `fitFontSize` (Task 9).

---

## File Structure

```
manifest.json                      extension manifest
package.json                       {"type":"module"}, test script
scripts/check-manifest.mjs         smoke check: every file the manifest names exists
src/shared/messages.js             message type constants
src/lyrics/title.js                cleanTitle
src/lyrics/lrc.js                  parseLrc, buildLines
src/lyrics/pick.js                 pickResult
src/lyrics/lrclib.js               searchLrclib, getLrclib (fetch wrappers)
src/lyrics/schedule.js             buildSchedule, frameState, sweepPosition
src/audio/biquad.js                createBiquad
src/audio/engines/classic.js       inline classic engine
src/audio/engines/classic-buffered.js  buffered test engine (Worker)
src/audio/engines/registry.js      engine ids → kind/module
src/audio/mono.js                  MonoDetector
src/audio/chunk-bridge.js          ChunkBridge (buffered-engine plumbing)
src/audio/host-worklet.js          AudioWorkletProcessor "engine-host"
src/audio/engine-worker.js         Worker running a buffered engine
src/audio/reverb.js                makeImpulse
src/offscreen/offscreen.html/.js   audio graph + messaging
src/background/service-worker.js  toggle, offscreen lifecycle, tab tracking, lyrics, storage
src/content/loader.js              classic content script that imports main.js
src/content/main.js                wiring on youtube.com
src/content/youtube.js             player/video helpers, isAdShowing
src/content/overlay.js             Overlay (DOM), fitFontSize
src/content/panel.js               Panel (DOM controls)
src/content/overlay.css            overlay + panel styles
src/setup/setup.html/.js           mic permission page
test/*.test.js                     node tests
```

---

### Task 1: Project scaffold and title cleanup

**Files:**
- Create: `package.json`, `.gitignore`, `src/lyrics/title.js`
- Test: `test/title.test.js`

**Interfaces:**
- Produces: `cleanTitle(title: string) -> { artist: string|null, track: string, query: string }`

- [ ] **Step 1: `git init`, add `package.json`** with `"type": "module"`, `"private": true`, `"scripts": {"test": "node --test test/"}`. Add `.gitignore` with `.DS_Store`.

- [ ] **Step 2: Write the failing tests**

```js
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { cleanTitle } from '../src/lyrics/title.js';
test('artist - track with tags', () => {
  assert.deepEqual(cleanTitle('Eason Chan - 富士山下 (Official MV) [HD]'),
    { artist: 'Eason Chan', track: '富士山下', query: 'Eason Chan 富士山下' });
});
test('CJK brackets', () => {
  const r = cleanTitle('【MV】陳奕迅《富士山下》官方 4K');
  assert.equal(r.track, '富士山下'); assert.equal(r.artist, '陳奕迅');
});
test('pipe and en dash separators', () => {
  assert.equal(cleanTitle('Adele – Hello | Official Music Video').track, 'Hello');
});
test('no separator still gives a query', () => {
  const r = cleanTitle('Someone Like You (Lyric Video)');
  assert.deepEqual(r, { artist: null, track: 'Someone Like You', query: 'Someone Like You' });
});
test('feat. removed from query', () => {
  assert.equal(cleanTitle('A - B ft. C (MV)').query, 'A B');
});
```

- [ ] **Step 3: Run** `npm test` → FAIL (module not found).

- [ ] **Step 4: Implement `cleanTitle` in `src/lyrics/title.js`.** Order: if `《…》` is present, the text inside is the track and the text before it (minus `【…】`) is the artist. Otherwise remove `(…)`, `[…]`, `【…】`, and the tags `Official MV|Official Music Video|Music Video|Lyric Video|Lyrics|MV|HD|4K|官方|高清` (case-insensitive, whole words), then split on the first ` - `, ` – `, ` — ` or ` | ` into artist and track, then drop any later `|` part, then remove a `ft.|feat.|featuring …` tail. Collapse whitespace. `query` = artist + " " + track, or just track.

- [ ] **Step 5: Run** `npm test` → PASS.

- [ ] **Step 6: Commit** `feat: scaffold project and add title cleanup`.

---

### Task 2: LRC parsing and line building

**Files:**
- Create: `src/lyrics/lrc.js`
- Test: `test/lrc.test.js`

**Interfaces:**
- Produces:
  - `parseLrc(text: string) -> Array<{ time: number /*s*/, text: string }>` sorted by time; empty `text` entries kept.
  - `buildLines(entries, { maxLineSec = 8, breakGapSec = 5 } = {}) -> Array<Line>` where `Line = { start: number, end: number, text: string, breakBefore: boolean }`, only non-empty entries.

- [ ] **Step 1: Write failing tests**
  - `parses mm:ss.xx, mm:ss, mm:ss.xxx`: `[00:12.34]a` → 12.34; `[01:02]b` → 62; `[00:01.500]c` → 1.5.
  - `multiple timestamps on one line`: `[00:10.00][00:30.00]chorus` → two entries, 10 and 30, both `chorus`.
  - `unsorted input comes out sorted`.
  - `metadata tags ignored`: `[ar:x]`, `[ti:y]`, `[length:3:00]` produce no entries.
  - `offset tag applied`: `[offset:+500]` with `[00:10.00]a` → 9.5 (LRC convention: positive offset = lyrics earlier).
  - `empty lines kept`: `[00:20.00]` → `{ time: 20, text: '' }`.
  - `buildLines end = next entry`: entries 0 'a', 3 'b' → a.end === 3.
  - `buildLines caps at 8s`: entries 0 'a', 20 'b' → a.end === 8.
  - `breakBefore`: first line true; line after an empty entry true; line where `start - prev.end >= 5` true; normal next line false.

- [ ] **Step 2: Run** `npm test` → FAIL.
- [ ] **Step 3: Implement** with a regex for `\[(\d+):(\d+)(?:\.(\d+))?\]`; the fraction is `Number('0.' + digits)`.
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat: parse LRC lyrics into timed lines`.

---

### Task 3: LRCLIB client and result picking

**Files:**
- Create: `src/lyrics/pick.js`, `src/lyrics/lrclib.js`
- Test: `test/pick.test.js`

**Interfaces:**
- Produces:
  - `pickResult(results: LrclibTrack[], videoDuration: number) -> { result: LrclibTrack|null, mayNotMatch: boolean }`. `LrclibTrack = { id, trackName, artistName, duration, syncedLyrics }`.
  - `searchLrclib(query: string, fetchFn = fetch) -> Promise<LrclibTrack[]>` → `GET https://lrclib.net/api/search?q=<encoded>`.
  - `getLrclib(id: number, fetchFn = fetch) -> Promise<LrclibTrack>` → `GET https://lrclib.net/api/get/<id>`.
  - Both send the header `Lrclib-Client: karaoke-overlay-prototype/0.1` and throw `Error('lrclib <status>')` when the response is not ok.

- [ ] **Step 1: Write failing tests**
  - `ignores results without syncedLyrics`.
  - `prefers video 0–90s longer`: video 260; tracks of 250 and 262 → picks 250 (video 10 s longer) over 262 (video shorter), `mayNotMatch: false`.
  - `closest when none in window`: video 400; tracks 200 and 290 → 290, `mayNotMatch: true`.
  - `video shorter than every track` → closest, `mayNotMatch: true`.
  - `no synced results` → `{ result: null, mayNotMatch: false }`.
  - `searchLrclib builds the URL and header`: a fake `fetchFn` records the URL and headers; assert the encoded `q` and the `Lrclib-Client` header.

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Score: in-window candidates sorted by `(video - track)` ascending; else all candidates by `|video - track|`. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: search LRCLIB and pick best lyrics`.

---

### Task 4: Lyric schedule (slots, breaks, countdown, sweep)

**Files:**
- Create: `src/lyrics/schedule.js`
- Test: `test/schedule.test.js`

**Interfaces:**
- Consumes: `Line` from Task 2.
- Produces:
  - `buildSchedule(lines: Line[], { leadSec = 4, holdSec = 1 } = {}) -> Schedule` where `Schedule = { items: Array<{ line: Line, index: number, slot: 0|1, showFrom: number, hideAt: number }>, countdowns: Array<{ from: number, to: number }> }`.
  - `frameState(schedule, t: number) -> { slots: [SlotState|null, SlotState|null], dots: 0|1|2|3|4 }`, `SlotState = { index, text, progress /*0..1*/ }`.
  - `sweepPosition(text: string, progress: number) -> { charIndex: number, charFraction: number }` — even split over non-space characters, indexes into `text` (spaces skipped); progress 1 → `{ charIndex: text.length, charFraction: 0 }`.

Rules (from the spec): lines are grouped into runs that start at each `breakBefore` line. In a run, the k-th line takes slot `k % 2`. The first two lines of a run show at `max(0, runStart - leadSec)`. A later line shows at `lines[k-2].end`. A line hides when the line two after it in the same run shows. The last two lines of a run hide at `lastLine.end + holdSec`. There is one countdown per run, `{ from: max(0, runStart - leadSec), to: runStart }`. Dots = `ceil(to - t)`, clamped to 1–4, while `from <= t < to`.

- [ ] **Step 1: Write failing tests** (lines built from the literal starts/ends given):
  - `alternates slots`: 4 lines at 5–8, 8–11, 11–14, 14–17 → slots 0,1,0,1.
  - `first pair shows leadSec early`: showFrom of lines 0 and 1 === 1.
  - `third line replaces first when first ends`: line 2 showFrom === 8; line 0 hideAt === 8.
  - `last two held then cleared`: lines 2 and 3 hideAt === 18.
  - `break restarts at slot 0`: lines 5–8, 8–11, 11–14 (break) 25–28 → the 25 s line has slot 0 even though the previous run ended on slot 0.
  - `screen clear during break`: `frameState(s, 20).slots` → `[null, null]`.
  - `countdown dots`: run start 25 → at t=21.5 dots 4, at 23.2 dots 2, at 25 dots 0.
  - `early first line clamps`: first line at 2 s → showFrom 0, countdown from 0.
  - `progress`: at t=6.5 on line 5–8 → progress 0.5.
  - `frameState is pure in t`: compute states at t = 30, 6, 15, 6 → both t=6 results deepEqual.
  - `sweepPosition skips spaces`: `('ab cd', 0.5)` → `{ charIndex: 3, charFraction: 0 }`; `('富士山下', 0.375)` → `{ charIndex: 1, charFraction: 0.5 }`.

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: schedule HK-style alternating lyric lines`.

---

### Task 5: Classic engine, biquad, and mono detector

**Files:**
- Create: `src/audio/biquad.js`, `src/audio/engines/classic.js`, `src/audio/mono.js`
- Test: `test/classic.test.js`, `test/mono.test.js`

**Interfaces:**
- Produces:
  - `createBiquad(type: 'lowpass'|'highpass', freq: number, q: number, sampleRate: number) -> { process(x: number): number }` (RBJ cookbook, direct form I).
  - `classic.js`: `export function createEngine({ sampleRate }) -> { latencySamples: 0, process(inL, inR, outL, outR, params: { strength: number }) }` (Float32Array blocks, any length).
  - `class MonoDetector { constructor({ sampleRate, windowSec = 0.5, holdSec = 3, threshold = 0.98, silenceRms = 1e-3 }); update(l: Float32Array, r: Float32Array): void; get isMono(): boolean }`.

Classic algorithm: per channel `lowL = LP150(L)`, `lowR = LP150(R)`; `side = HP150((L - R) / 2)`; `procL = lowL + side`, `procR = lowR - side`; `out = (1 - s) * in + s * proc`. Q = 0.7071.

- [ ] **Step 1: Write failing tests** (48 kHz, 1 s signals, RMS measured over the last 0.5 s):
  - `removes centered 1 kHz tone`: L = R = sin → output RMS < 0.05 × input RMS on both channels.
  - `keeps side-panned 1 kHz tone`: L = sin, R = −sin → output RMS > 0.9 × input.
  - `keeps centered 60 Hz bass`: L = R = sin 60 Hz → output RMS > 0.8 × input.
  - `strength 0 is exact passthrough`: output equals input sample for sample.
  - `processes in 128-sample blocks the same as one block`: same output either way.
  - Mono: `identical noise for 3.5s → isMono`; `independent noise → not mono`; `silence never flips to mono`; `stereo after mono flips back` (after one window of stereo).

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** MonoDetector: compute Pearson correlation per window; count consecutive sounding windows above threshold; `isMono` when count × windowSec ≥ holdSec; reset the count on any sounding window below threshold. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: add classic vocal-cancel engine and mono detection`.

---

### Task 6: Buffered-engine plumbing and test engine

**Files:**
- Create: `src/audio/chunk-bridge.js`, `src/audio/engines/classic-buffered.js`, `src/audio/engines/registry.js`
- Test: `test/chunk-bridge.test.js`

**Interfaces:**
- Consumes: classic `createEngine` (Task 5).
- Produces:
  - `class ChunkBridge { constructor({ chunkSize, latencySamples }); pushInput(l: Float32Array, r: Float32Array): { left: Float32Array, right: Float32Array } | null; receiveOutput(chunk: { left, right }): void; pullOutput(outL: Float32Array, outR: Float32Array): void; get underruns(): number }`. It requires `latencySamples >= chunkSize` (constructor throws otherwise). Output is silent until `latencySamples` input samples have been pushed; after that it reads from the queue, and an empty queue gives silence and `underruns++`.
  - `classic-buffered.js`: `export function createEngine({ sampleRate }) -> { chunkSize: 8192, latencySamples: sampleRate, async processChunk({ left, right }, params) -> { left, right } }`, wrapping the classic engine.
  - `registry.js`: `export const ENGINES = { classic: { kind: 'inline' }, 'classic-buffered-test': { kind: 'buffered', module: './classic-buffered.js' } }; export const DEFAULT_ENGINE = 'classic';`

- [ ] **Step 1: Write failing tests**
  - `identity engine delays by exactly latencySamples`: chunkSize 256, latency 512. Push a ramp in 128-blocks; for each chunk returned, `receiveOutput` it right away; pull after each push. The concatenated output equals the input shifted by 512 (zeros first).
  - `late chunk → silence and underrun counted`: withhold the returned chunks; once past latency, pulled blocks are zeros and `underruns > 0`.
  - `rejects latency < chunkSize`.
  - `buffered test engine matches inline classic`: same input → the same samples (chunked vs block processing).

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: add buffered engine bridge and test engine`.

---

### Task 7: Offscreen audio graph (worklet host, worker, mic, reverb)

**Files:**
- Create: `src/audio/host-worklet.js`, `src/audio/engine-worker.js`, `src/audio/reverb.js`, `src/offscreen/offscreen.html`, `src/offscreen/offscreen.js`, `src/shared/messages.js`

**Interfaces:**
- Consumes: Tasks 5–6.
- Produces (`messages.js`, string constants, all messages are `{ type, target?, ...payload }`):
  - To offscreen (`target: 'offscreen'`): `OFFSCREEN_START {streamId, engineId, params}`, `OFFSCREEN_STOP {}`, `OFFSCREEN_PARAMS {params}`, `OFFSCREEN_PASSTHROUGH {on: boolean}`.
  - From offscreen: `OFFSCREEN_STATUS {latencySeconds: number, mono: boolean, micError: null|'denied'|'unavailable'}`.
  - `Params = { strength: 0..1, micOn: boolean, micGain: 0..2, reverb: 0..1 }`, `DEFAULT_PARAMS = { strength: 1, micOn: true, micGain: 1, reverb: 0.3 }`.
  - Content ↔ service worker: `KARAOKE_STATE {on}`, `AUDIO_STATUS {latencySeconds, mono, micError}`, `PARAMS_SET {params}`, `PAGE_WATCH {isWatch}`, `LYRICS_AUTO {videoId, title, duration}` → `{ lrc: string|null, track: LrclibTrack|null, mayNotMatch, offset }`, `LYRICS_SEARCH {query}` → `LrclibTrack[]`, `LYRICS_CHOOSE {videoId, id}` → `{ lrc, track }`, `OFFSET_SET {videoId, offset}`.
- `makeImpulse(ctx: BaseAudioContext, seconds = 2, decay = 3) -> AudioBuffer`: stereo noise × `(1 - i/len) ** decay`.

Behaviour:
- `host-worklet.js` registers `'engine-host'`. Its processorOptions are `{ engineId, kind }`. Inline: it statically imports the classic engine. Buffered: it waits for a `{type:'connect'}` port message carrying a `MessagePort`, then `{type:'config', chunkSize, latencySamples}`, and uses `ChunkBridge`. It handles `{type:'params', params}` and `{type:'passthrough', on}` (passthrough → strength 0). It runs `MonoDetector` on the input and posts `{type:'mono', value}` when the value changes.
- `engine-worker.js` (module Worker): `{type:'init', module, sampleRate}` → dynamic `import()` → replies `{type:'config', chunkSize, latencySamples}`. Then it processes `{type:'chunk', left, right, params}` messages on its port and replies with transferred buffers.
- `offscreen.js`, on `OFFSCREEN_START`:
  - Create the AudioContext and `addModule(host-worklet)`.
  - Tab stream: `getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } } })` → host node (`outputChannelCount: [2]`) → destination.
  - Mic per the Global Constraints → `micGain` → destination and → convolver → `wetGain(reverb)` → destination.
  - When the mic fails, send `micError` but keep tab audio running.
  - `micOn: false` or passthrough sets `micGain` to 0.
  - `latencySeconds = (engine latencySamples / sampleRate) + ctx.baseLatency`.
  - `OFFSCREEN_STOP` stops every track and closes the context and the worker.

- [ ] **Step 1: Implement the files above.**
- [ ] **Step 2: Run** `npm test` → existing tests still PASS. Run `node --check` on each new file → no syntax errors.
- [ ] **Step 3: Commit** `feat: add offscreen audio graph with engine host`.

(This task is verified in the browser in Task 10. Its logic was tested in Tasks 5–6.)

---

### Task 8: Service worker, manifest, setup page

**Files:**
- Create: `manifest.json`, `src/background/service-worker.js`, `src/setup/setup.html`, `src/setup/setup.js`, `scripts/check-manifest.mjs`
- Test: `test/manifest.test.js` (runs the check script's exported function)

**Interfaces:**
- Consumes: messages (Task 7), lrclib/pick/title (Tasks 1, 3).
- Produces: `checkManifest(rootDir: string) -> string[]` (missing file paths), exported from `scripts/check-manifest.mjs`.

Manifest:
- `"manifest_version": 3`, name "YouTube Karaoke", version "0.1.0".
- `"permissions": ["tabCapture", "offscreen", "storage", "webNavigation"]`, `"host_permissions": ["https://www.youtube.com/*", "https://lrclib.net/*"]`.
- `"background": {"service_worker": "src/background/service-worker.js", "type": "module"}`, an `"action"` with no popup.
- Content script `src/content/loader.js` + css `src/content/overlay.css` on `https://www.youtube.com/*`.
- `web_accessible_resources`: `src/content/*.js`, `src/lyrics/*.js`, `src/shared/*.js` for `https://www.youtube.com/*`.

Service worker behaviour:
- `action.onClicked(tab)`:
  - If the tab isn't a youtube.com page → set the badge "?" for 2 s and return.
  - If it is the karaoke tab → stop.
  - Otherwise stop any other karaoke tab, then `getMediaStreamId({ targetTabId })`, create the offscreen doc (`reasons: ['USER_MEDIA']`) if missing, and send `OFFSCREEN_START` with stored params (default `DEFAULT_PARAMS`).
  - Badge "ON". Send `KARAOKE_STATE {on:true}` to the tab.
- Stop: send `OFFSCREEN_STOP`, close the offscreen doc, clear the badge, send `KARAOKE_STATE {on:false}`.
- Auto-stop on `tabs.onRemoved`, and on `webNavigation.onCommitted` with `frameId === 0` for the karaoke tab (covers reload and leaving the site).
- Relay `OFFSCREEN_STATUS` → `AUDIO_STATUS` to the karaoke tab. When `micError === 'denied'`, open the setup page.
- `PARAMS_SET` stores to `storage.local.params` and forwards. `PAGE_WATCH` → `OFFSCREEN_PASSTHROUGH {on: !isWatch}`.
- `LYRICS_AUTO`:
  - If `video:<id>` is stored, use its `lyricsId` via `getLrclib`.
  - Otherwise `cleanTitle` → `searchLrclib(query)` → `pickResult`, and store `{ lyricsId, offset: 0 }`.
  - On network failure return `lrc: null`.
- `LYRICS_CHOOSE` stores the new `lyricsId`. `OFFSET_SET` stores the offset.
- `runtime.onInstalled` with reason `install` → open the setup page.

Setup page: an "Allow microphone" button runs `getUserMedia({audio:true})`, then shows a live level meter (AnalyserNode RMS bar). The page explains:
- Use wired headphones or speakers; Bluetooth adds a noticeable delay.
- Keep the mic away from the speakers to avoid howling.
- Click the toolbar icon on a YouTube video to start.

- [ ] **Step 1: Write failing test** `manifest lists only existing files`: `checkManifest(projectRoot)` → `[]`. It must also fail when given a temp dir whose manifest names a missing file.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the manifest, service worker, setup page and check script. Content files may be stubs until Task 9. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: add service worker, manifest, and mic setup page`.

---

### Task 9: Content script — overlay, panel, YouTube wiring

**Files:**
- Create: `src/content/loader.js`, `src/content/main.js`, `src/content/youtube.js`, `src/content/overlay.js`, `src/content/panel.js`, `src/content/overlay.css`
- Test: `test/content.test.js`

**Interfaces:**
- Consumes: `parseLrc`, `buildLines` (Task 2); `buildSchedule`, `frameState`, `sweepPosition` (Task 4); messages (Task 7).
- Produces:
  - `youtube.js`: `getPlayer() -> HTMLElement|null` (`#movie_player`), `getVideo() -> HTMLVideoElement|null` (`#movie_player video`), `getVideoId(url: string) -> string|null`, `isWatchUrl(url) -> boolean`, `isAdShowing(playerEl) -> boolean` (`classList.contains('ad-showing')`), `getVideoTitle() -> string` (`h1.ytd-watch-metadata` text, else `document.title` without " - YouTube").
  - `overlay.js`: `fitFontSize(textWidthAtBase: number, maxWidth: number, baseSize: number, minSize = 14) -> number`; `class Overlay { constructor(playerEl); setSchedule(schedule|null); render(t: number); setBand(on: boolean); destroy() }`.
  - `panel.js`: `class Panel { constructor(playerEl, handlers); setParams(p); setOffset(sec); setStatus({ mono, micError, mayNotMatch, noLyrics, trackLabel }); showResults(tracks); destroy() }`. `handlers = { onParams, onOffset(delta|'reset'), onSearch(query), onChoose(id), onBand(on) }`.

Behaviour:
- `loader.js`: `import(chrome.runtime.getURL('src/content/main.js'))`.
- `main.js`:
  - On `KARAOKE_STATE {on:true}`: if on a watch page, mount the Overlay and Panel and load lyrics (`LYRICS_AUTO`). Start a rAF loop: `t = video.currentTime + offset - latencySeconds`, and hide the overlay while `isAdShowing`.
  - Listen for `yt-navigate-finish`: send `PAGE_WATCH`, unmount on non-watch pages, and reload lyrics when the video ID changes.
  - `KARAOKE_STATE {on:false}` → unmount everything.
- Overlay:
  - Two `.kk-line` elements placed as in the spec: upper left at `bottom: 17%; left: 6%`, lower right at `bottom: 5%; right: 6%`. Dots go above the upper line.
  - Base font size = `playerHeight * 0.065`, shrunk per line with `fitFontSize` to `0.88 * playerWidth`.
  - The sung layer is clipped to `sweepPosition`, converted to pixels by measuring character boxes with `Range.getBoundingClientRect` once per line.
  - Colors: unsung text white with a 6px `#10233f` stroke; sung text `#2f8fff` with a 6px white stroke (`paint-order: stroke fill`).
  - Band: a black 85% opacity strip covering the bottom 22% of the player.
  - `pointer-events: none` on everything except the panel.
- Panel, collapsible, in the top-right corner of the player:
  - vocal removal 0–100, mic on/off, mic volume 0–200, reverb 0–100
  - offset −0.5 / +0.5 / reset, with the current value shown
  - lyrics search box and results list (`artist – track (m:ss)`)
  - band toggle
  - status line:
    - "This video is mono — vocals can't be removed"
    - "Lyrics may not match this video"
    - "No lyrics found — try searching"
    - "Allow the mic on the setup page"

- [ ] **Step 1: Write failing tests**
  - `isAdShowing reads ad-showing class` (fake `{ classList: { contains: c => c === 'ad-showing' } }`).
  - `getVideoId` handles `/watch?v=abc&t=10` → `'abc'`, and non-watch → null.
  - `isWatchUrl` true only for `/watch`.
  - `fitFontSize` returns base when it fits; shrinks proportionally (text 1000 at 40, max 500 → 20); never below `minSize`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (DOM classes have no Node tests; they are checked in Task 10). **Step 4: Run** `npm test` → PASS; `node scripts/check-manifest.mjs` prints nothing.
- [ ] **Step 5: Commit** `feat: draw HK-style lyric overlay and control panel on YouTube`.

---

### Task 10: Manual end-to-end check in Chrome

- [ ] **Step 1:** In `chrome://extensions`, turn on Developer mode, click "Load unpacked" and select the project folder. Expected: no errors on the card, and the setup page opens.
- [ ] **Step 2:** Allow the mic on the setup page. Expected: the meter moves when you speak.
- [ ] **Step 3:** Open a stereo Cantopop MV and click the icon. Expected:
  - badge "ON"
  - vocals clearly reduced, with bass still present
  - your voice heard with reverb
  - the panel appears, lyrics are found, and lines alternate left/right with the blue sweep in time
- [ ] **Step 4:** Check the following. Expected: each behaves as the spec says.
  - fullscreen and theater mode
  - offset ±0.5
  - band toggle
  - seeking backwards
  - an ad, if one plays (overlay hidden)
- [ ] **Step 5:** Navigate to the home page and then to another video. Expected: on the home page the overlay hides and the audio is normal; on the next video, new lyrics load.
- [ ] **Step 6:** Open a mono video. Expected: the mono warning appears within ~3 s.
- [ ] **Step 7:** Reload the page. Expected: karaoke turns off and the badge clears.
- [ ] **Step 8:** Switch the engine to `classic-buffered-test` (temporary: set `DEFAULT_ENGINE`). Expected: the audio is ~1 s late, and the lyrics shift to match it.
- [ ] **Step 9:** Note any failures and fix them, with a test for each where the logic is pure. Commit with `fix: …` messages.
