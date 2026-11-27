# AI Vocal Removal + Lyrics Auto-Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the classic vocal remover with an on-GPU AI separator. A hidden copy of the video plays ahead to hide the AI's delay, and the lyrics auto-sync from the AI's separated vocals.

**Architecture:**
- **AI engine:** a buffered engine (`ai.js`) that runs in the existing engine Worker. It wraps onnxruntime-web (WebGPU) and HT-Demucs-ft-vocals behind a streaming overlap-add segmenter, and returns the instrumental plus a vocal envelope.
- **Offscreen graph:** gains engine hot-swap, hold/flush, and a zero-delay direct path.
- **Content script:** a pure look-ahead reducer drives a hidden same-origin embed player. A pure auto-sync estimator turns vocal envelopes into a lyrics offset.

**Tech Stack:** Chrome MV3, plain JS ES modules (no build step), Web Audio, onnxruntime-web 1.27.0 (vendored), WebGPU, Node 25 `node:test`.

**Spec:** `docs/specs/2026-11-25-ai-removal-autosync-design.md` (v1 spec: `docs/specs/2026-11-25-karaoke-extension-design.md`)

## Global Constraints

- No remote code. onnxruntime-web is vendored under `vendor/onnxruntime-web/` (with its LICENSE). The model is downloaded at runtime and cached with the Cache Storage API, cache name `karaoke-models-v1`.
- Model: `https://huggingface.co/monteslu/htdemucs-ft-webgpu/resolve/main/htdemucs_ft_vocals_safe16.onnx` (87,695,109 bytes). Session: `executionProviders: [{ name: 'webgpu', forceCpuNodeNames: CPU_NODES }]`, where CPU_NODES = the 16 node names on the `monteslu/htdemucs-web-onnx` model card.
- Model I/O:
  - Inputs: `mix [1,2,343980]`, `mag [1,4,2048,336]`. Outputs: `x [1,4,4,2048,336]`, `xt [1,4,2,343980]`.
  - Vocals = stem index 3: `xt[3] + iSTFT(x[3])`.
  - Model rate 44,100 Hz. Pipeline rate 48,000 Hz. 1 model segment = 374,400 samples at 48 kHz.
- STFT (port of demucs-web 1.0.2 `src/fft.js` and `src/processor.js`, MIT, with attribution header):
  - n_fft 4096, hop 1024, periodic Hann, scaled 1/√4096.
  - Reflect padding 1536 left / 1620 right, then a center pad of 2048.
  - Keep frames 2..337 and bins 0..2047. Channels [Lre, Lim, Rre, Rim].
  - iSTFT output: 343,980 samples from offset 3584.
- Overlap 25%: segment S = 374,400, overlap O = 93,600, stride = 280,800 (at 48 kHz). Linear crossfade.
- Latency: `L = (bridge latencySamples + O) / 48000 + ctx.baseLatency`. Bridge latencySamples = stride + max(2 s, 2 × warm-up seconds) × 48000. If warm-up > 0.8 × stride seconds, the engine fails with `too slow`.
- Spike pass bar:
  - no NaN or Inf
  - estimated vocals correlate ≥ 0.7 with the true voice, and the instrumental correlates ≤ 0.3 with it, on the synthetic test mix
  - median time per segment ≤ 2.9 s
- Sync loop:
  - runs every 250 ms
  - `|err| > 1 s` → re-prime
  - `|err| > 0.04 s` → `hidden.playbackRate = 1 − clamp(err × 0.5, −0.02, 0.02)`
  - the hidden copy has `preservesPitch = false`
- Auto-sync:
  - 10 Hz grid; shifts d ∈ [−30, +90] s in 0.1 s steps; 60 s window
  - lock when the best score ≥ 0.3, it beats the best score outside ±1.5 s by ≥ 0.1, and there are ≥ 6 s of voiced frames in the window
  - switch to a new offset only after it wins two estimates in a row
  - early onset: ≥ 0.5 s voiced after ≥ 3 s quiet
- Lyric time = `video.currentTime − autoOffset − manualOffset`. Engine latency is no longer subtracted: look-ahead aligns the picture with the sound.
- Defaults: `params.engine = 'ai'`, `params.autoSync = true`. Per video: `video:<id> = { lyricsId, mayNotMatch, offset, autoOffset, offsetMigrated }`.
- New permissions: `unlimitedStorage`. New hosts: `https://huggingface.co/*`, `https://*.hf.co/*`.
- Commits: one per task, `type: summary`, ending with the Co-Authored-By line.

## Review Focus

1. **Seeking or pausing during the priming countdown.** The countdown must restart at the new spot; a stale countdown must not resume the video. Pinned by `lookaheadStep: user seek during priming re-primes at the new time` (Task 6).
2. **The hidden copy's ad starting mid-song.** No ad audio may reach the speakers, and singing resumes after the ad. Pinned by `lookaheadStep: hidden ad mid-song flushes and re-primes` (Task 6).
3. **Songs with a long instrumental break.** Auto-sync must not slide the lyrics during the silence. Pinned by `AutoSync: holds offset through a 20 s break` (Task 7).
4. **Model download interrupted** (network drop, closed tab). The next start must not use a truncated cached file. Pinned by `fetchModel: a failed download is not cached` (Task 3).
5. **A slow GPU leaving gaps.** Repeated underruns must fall back to Classic rather than play choppy audio. Pinned by `underrunWatch: 3 underruns within 20 s trips fallback` (Task 4).

---

## File Structure

```
vendor/onnxruntime-web/          ort-web 1.27.0 dist files actually used + LICENSE
src/audio/ai/dsp.js              FFT, demucs STFT/iSTFT, resample (whole-buffer)
src/audio/ai/segmenter.js        OverlapSegmenter (streaming overlap-add)
src/audio/ai/envelope.js         rmsEnvelope
src/audio/ai/model-store.js      fetchModel (download + progress + Cache Storage)
src/audio/ai/cpu-nodes.js        CPU_NODES (16 names)
src/audio/ai/htdemucs.js         createSeparator (ort session + DSP → vocals for one segment)
src/audio/engines/ai.js          buffered engine: segmenter + separator + envelope + warm-up/latency
src/audio/chunk-bridge.js        + hold, flush/generation
src/audio/underrun-watch.js      underrunWatch
src/audio/host-worklet.js        + hold/flush/generation, underrun reporting, chunk meta
src/audio/engine-worker.js       + async engine, progress, envelope, generation echo
src/offscreen/offscreen.js       + engine swap, AI preload, routes, hold/flush, VOCAL_ACTIVITY
src/shared/messages.js           + AUDIO_CONTROL, OFFSCREEN_CONTROL, VOCAL_ACTIVITY
src/background/service-worker.js + relays, engine choice at start, autoOffset storage
src/content/lookahead-core.js    lookaheadStep (pure reducer)
src/content/lookahead.js         Lookahead (DOM: embed iframe, observe, perform actions)
src/lyrics/autosync.js           AutoSync (pure estimator)
src/content/overlay.js           + setCountdown(text|null), dim
src/content/panel.js             + engine switch/status, auto-sync toggle/status
src/content/main.js              wiring
dev/ai-demo.html, dev/ai-demo.js spike page
test/*.test.js
```

---

### Task 1: DSP — FFT, demucs STFT/iSTFT, resampler

**Files:** Create `src/audio/ai/dsp.js`. Test `test/dsp.test.js`.

**Interfaces — Produces:**
- `fft(re: Float64Array, im: Float64Array, inverse = false): void` (in place, radix-2, length a power of two)
- `demucsStft(left: Float32Array, right: Float32Array) -> Float32Array` of length 4·2048·336, layout `[ch][bin][frame]` with ch = [Lre, Lim, Rre, Rim]. This is the model's `mag` input.
- `demucsIstft(spec: Float32Array /* [2][2048][336] re,im for ONE stereo stem = 4·2048·336 */) -> { left: Float32Array, right: Float32Array }`, each 343,980 samples.
- `resample(x: Float32Array, fromRate: number, toRate: number, outLength: number) -> Float32Array` (windowed sinc, 32 taps, Hann).

- [ ] **Step 1:** Fetch the reference: `npm pack demucs-web@1.0.2` into the scratchpad, untar, read `src/fft.js` and `src/processor.js` (`stft`, `istft`, `prepareModelInput`, `standaloneIspec`). Port them faithfully into `dsp.js`, with an MIT attribution header naming demucs-web and its author.
- [ ] **Step 2: Write failing tests**
  - `fft round trip`: random 4096 → fft → inverse ⇒ max abs error < 1e-9.
  - `demucsStft shape and peak`: a 1 kHz sine at 44.1 kHz in both channels → output length 4·2048·336. In a middle frame the largest magnitude is at bin round(1000·4096/44100) = 93 (±1).
  - `stft → istft round trip`: random stereo 343,980 samples → demucsIstft(demucsStft) ⇒ RMS error < 1e-3 × input RMS, ignoring the first and last 4096 samples.
  - `resample round trip`: 1 kHz sine, 374,400 samples at 48 k → 343,980 at 44.1 k → 374,400 at 48 k ⇒ RMS error < 1% of signal RMS, ignoring 64 samples at each edge.
- [ ] **Step 3:** Run `npm test` → FAIL (module missing). **Step 4:** Implement. **Step 5:** `npm test` → PASS.
- [ ] **Step 6: Commit** `feat: add demucs STFT/iSTFT, FFT and resampler`.

---

### Task 2: Streaming overlap-add segmenter and vocal envelope

**Files:** Create `src/audio/ai/segmenter.js`, `src/audio/ai/envelope.js`. Test `test/segmenter.test.js`.

**Interfaces — Produces:**
- `class OverlapSegmenter { constructor({ segmentSize: 374400, overlap: 93600, separate: async (l, r) => ({ left, right }) }); get stride(): number; get outputDelaySamples(): number /* = overlap */; async processStride(l: Float32Array, r: Float32Array) -> { mixL, mixR, vocL, vocR } }`
  - Input: exactly `stride` new samples per channel.
  - Output: `stride` samples, delayed by `overlap`: the mix (from history) and the crossfaded vocals. History starts as `overlap` zeros.
  - Crossfade over the first `overlap` samples of each segment, linear: the previous segment's tail weight is 1 − i/overlap, the new segment's head weight is i/overlap.
- `rmsEnvelope(l: Float32Array, r: Float32Array, frameSamples: number) -> Float32Array` (one RMS value per full frame of (l+r)/2).

- [ ] **Step 1: Write failing tests**
  - `identity separate → output = input delayed by overlap`: use small sizes (segmentSize 400, overlap 100) so the test is fast. Feed 10 strides of a ramp ⇒ the concatenated `vocL` and `mixL` equal the input shifted by 100, zeros first.
  - `half separate → vocals = 0.5 × delayed input` (the crossfade sums to 1).
  - `segments are called with overlap context`: the spy's 2nd call starts with the last 100 samples of stride 1.
  - `rmsEnvelope`: constant 0.5 in both channels ⇒ every frame 0.5. Length = floor(n / frame).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: add overlap-add segmenter and vocal envelope`.

---

### Task 3: Vendor ort-web, model store, separator, AI engine, spike page — **CHECKPOINT**

**Files:**
- Create: `vendor/onnxruntime-web/*`, `src/audio/ai/model-store.js`, `src/audio/ai/cpu-nodes.js`, `src/audio/ai/htdemucs.js`, `src/audio/engines/ai.js`, `dev/ai-demo.html`, `dev/ai-demo.js`, `dev/make-test-voice.sh`.
- Modify: `src/audio/engines/registry.js`.
- Test: `test/model-store.test.js`, `test/ai-engine.test.js`.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `fetchModel(url, { onProgress, cache, fetchFn }) -> Promise<ArrayBuffer>`:
    - Checks `cache.match(url)` first.
    - Otherwise streams the download, calling `onProgress(fraction)` from `content-length`.
    - Calls `cache.put` only after the full body is read and its size matches `content-length`.
  - `CPU_NODES: string[]` (16 names).
  - `createSeparator({ ort, modelBuffer }) -> Promise<{ separate(l: Float32Array, r: Float32Array /* 374400 @48k */) -> Promise<{ left, right }> /* vocals @48k */ }>`. Internally: resample to 343,980, `demucsStft`, run, vocals = `xt[3]` + `demucsIstft(x[3])`, resample back.
  - `ai.js`: `export async function createEngine({ sampleRate, onProgress, deps })`, where `deps` (for tests) = `{ loadOrt, fetchModel, createSeparator, now }`. It returns:
    - `{ chunkSize: stride, latencySamples, outputDelaySamples: 93600, warmupSeconds, async processChunk({ left, right }, params) -> { left, right, envelope: { frameSec: 0.05, values } } }`
    - Instrumental = mix − strength × vocals.
    - The warm-up runs one silent segment through `separate`.
    - `latencySamples` follows the Global Constraints formula. It throws `Error('too slow')` past the limit.
  - registry: `ai: { kind: 'buffered', module: './ai.js' }`.

- [ ] **Step 1: Vendor ort-web.**
  - `npm pack onnxruntime-web@1.27.0` into the scratchpad and untar.
  - Copy into `vendor/onnxruntime-web/`: `LICENSE`, `ort.webgpu.bundle.min.mjs`, and the `ort-wasm-simd-threaded.jsep.{mjs,wasm}` files that bundle loads (check `dist/`; copy only what's used).
  - Record the version in `vendor/onnxruntime-web/VERSION`.
- [ ] **Step 2: Copy CPU_NODES** verbatim from the `monteslu/htdemucs-web-onnx` model card (fetch the README) into `cpu-nodes.js`, with a source comment. Expected: 16 names, the first `/ReduceMean`, the last `/Div_1`.
- [ ] **Step 3: Write failing tests**
  - `fetchModel reports progress and caches` (fake fetch streaming 3 chunks with content-length; fake cache): progress is increasing and ends at 1; the 2nd call doesn't fetch.
  - `fetchModel: a failed download is not cached` (stream errors midway): rejects, and `cache.put` is never called.
  - `ai engine latency from warm-up`: fake separator (identity × 0.5), fake `now` making warm-up 1.5 s ⇒ `latencySamples = 280800 + 3 × 48000`.
  - `ai engine too slow`: warm-up 5 s ⇒ rejects `/too slow/`.
  - `ai engine instrumental = mix − strength·vocals`: with the half separator and strength 1 ⇒ output = 0.5 × input delayed by 93,600. Envelope length = 280800 / 2400.
- [ ] **Step 4:** FAIL → implement `model-store.js`, `ai.js` (`deps` default to the real ones: `loadOrt` = dynamic import of the vendored bundle with `ort.env.wasm.wasmPaths` set to the vendor dir), and `htdemucs.js` → PASS.
- [ ] **Step 5: Spike page.**
  - `dev/make-test-voice.sh` uses macOS `say` + `afconvert` to make `dev/test-voice.wav` (mono, 44.1 kHz, ~20 s of speech; generated file, gitignored).
  - `dev/ai-demo.html` / `ai-demo.js` (module):
    - Builds a 48 kHz stereo test mix: the voice centered, plus side-panned synthetic instruments (sawtooth chords, kick and hat noise bursts).
    - Runs `createEngine` from `ai.js` with the real deps, feeding strides.
    - Reports: WebGPU available, download progress, warm-up time, per-segment times (median), NaN check, correlation of the estimated vocals with the true voice, and of the instrumental with the voice.
    - Lets a user pick their own audio file and listen to vocals or instrumental.
    - Results also go into `window.aiDemoResult` for automated reading.
- [ ] **Step 6: Run the spike** on the owner's Mac. Serve the folder; open `dev/ai-demo.html` in the built-in browser if `navigator.gpu` exists, else ask the owner to open it in Chrome. **Expected** (Global Constraints bar): no NaN, voice correlation ≥ 0.7, instrumental-voice correlation ≤ 0.3, median ≤ 2.9 s.
- [ ] **Step 7: Commit** `feat: add AI separation engine and spike page`. Record the spike numbers in the ledger.
- [ ] **CHECKPOINT:**
  - **Pass:** continue with Task 4.
  - **Fail on speed or NaN:** write a follow-up task for `monteslu/htdemucs-web-onnx` (21-piece chain runner over the same `createSeparator` interface) and run it.
  - **Both fail:** stop and report to the owner.

---

### Task 4: Pipeline control — bridge hold/flush, worker, offscreen engine swap and routes

**Files:**
- Modify: `src/audio/chunk-bridge.js`, `src/audio/host-worklet.js`, `src/audio/engine-worker.js`, `src/offscreen/offscreen.js`, `src/shared/messages.js`.
- Create: `src/audio/underrun-watch.js`.
- Test: `test/chunk-bridge.test.js` (extend), `test/underrun-watch.test.js`.

**Interfaces — Produces:**
- `ChunkBridge`: `setHold(on: boolean)` (no push, zero output without advancing). `flush(): number` (resets all counters and queues, returns the new generation). `receiveOutput(chunk, generation)` ignores stale generations. `pushInput` returns `{ left, right, generation, inputStart }`.
- `underrunWatch({ limit: 3, windowSec: 20 }) -> { report(nowSec): boolean /* true = trip */ }`.
- Messages:
  - `AUDIO_CONTROL` (content → SW, `{ op, value }`) → `OFFSCREEN_CONTROL` (SW → offscreen, `target: 'offscreen'`). Ops:
    - `'engine'`: `'ai'|'classic'`
    - `'route'`: `'engine'|'direct'`
    - `'hold'`: boolean
    - `'flush'`
  - `VOCAL_ACTIVITY` (offscreen → SW → karaoke tab) `{ epochMs, frameSec, values: number[] }`.
- Status fields added to `OFFSCREEN_STATUS`/`AUDIO_STATUS`: `engine`, `engineState: 'loading'|'ready'|'failed'`, `progress: { phase, fraction }|null`, `failReason`, `underruns`. `latencySeconds` = total delay L.
- Offscreen behaviour:
  - **On start:** the classic host comes up at once. If `params.engine === 'ai'`, it preloads the AI in a Worker (progress → status). The AI host isn't connected until `engine: 'ai'`.
  - **Two parallel paths:** `source → host → engineGain → dest` and `source → directGain → dest`. `route` sets the gains 1/0.
  - **Swap:** the new host is connected and the old one disconnected and terminated.
  - **Underruns:** the worklet posts `{type:'underrun'}`. When the watch trips, the engine goes back to classic and status is `failed: 'too slow'`.
  - **Envelopes:** stamped with the epoch of the chunk's output start. The worklet sends `contextTime` with each chunk; `epochMs = performance.timeOrigin + ts.performanceTime + (chunkContextTime − ts.contextTime) × 1000 − outputDelaySamples/48`, from `ctx.getOutputTimestamp()`.

- [ ] **Step 1: Write failing tests**
  - `hold freezes push and pull`.
  - `flush drops stale output` (receiveOutput with the old generation is ignored; output silent until re-primed).
  - `pushInput reports inputStart`.
  - `underrunWatch: 3 underruns within 20 s trips fallback; spread out does not`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement the bridge and watch → PASS. Then implement the worklet, worker and offscreen changes per the behaviour above. `node --check` all changed files.
- [ ] **Step 4:** Run `npm test` → PASS. `node scripts/check-manifest.mjs` → no output.
- [ ] **Step 5: Commit** `feat: engine swap, hold/flush and direct route in the audio pipeline`.

---

### Task 5: Service worker relays and storage

**Files:** Modify `src/background/service-worker.js`, `manifest.json`. Test `test/manifest.test.js` (already covers the files).

**Interfaces — Produces:**
- `AUDIO_CONTROL` from the karaoke tab → `OFFSCREEN_CONTROL`.
- `VOCAL_ACTIVITY` → karaoke tab.
- `AUTO_OFFSET_SET {videoId, autoOffset}`: stores it. On the first lock for a video (`!offsetMigrated`), it also sets `offset: 0, offsetMigrated: true` and returns `{ offset }`.
- `LYRICS_AUTO` response also includes `autoOffset` (or null).
- Start: `OFFSCREEN_START` gets `params` including `engine`.
- Manifest: add the `unlimitedStorage` permission and the hosts `https://huggingface.co/*` and `https://*.hf.co/*`.

- [ ] **Step 1:** Implement. **Step 2:** `npm test` → PASS; `node --check`. **Step 3: Commit** `feat: relay audio control and store auto offsets`.

---

### Task 6: Look-ahead reducer and DOM controller

**Files:** Create `src/content/lookahead-core.js`, `src/content/lookahead.js`. Test `test/lookahead.test.js`.

**Interfaces — Produces:**
- `initialLookahead() -> State` (`{ phase: 'off' }`).
- `lookaheadStep(state, obs) -> { state, actions }`.
  - `obs = { kind: 'start'|'tick'|'seeked'|'stop', L, visible: { t, paused, ad }, hidden: { t, paused, ad, error }, seekTo? }`
  - Phases: `off | priming | running | paused | visibleAd | failed`. State keeps `primeAt` and `rate`.
  - Actions (objects with `type`): `pauseVisible`, `playVisible`, `muteVisible {on}`, `dimVisible {on}`, `seekHidden {t}`, `playHidden`, `pauseHidden`, `hiddenRate {rate}`, `audio {op, value}`, `countdown {seconds|null}`, `fallback {reason}`.
- `class Lookahead { constructor(playerEl, videoEl, videoId, { send, onCountdown, onFallback }); start(L); stop(); }`:
  - Creates the iframe `https://www.youtube.com/embed/<id>?autoplay=1&controls=0&playsinline=1&rel=0&start=<floor T>` at 2×2 px with `opacity:0; pointer-events:none`, inside the player.
  - Finds `#movie_player video` in `iframe.contentDocument`, and sets `preservesPitch = false` and `muted = false`.
  - Ticks every 250 ms; listens for `seeking` on the visible video.
  - Error = an `.ytp-error` element in the iframe, or no playable video within 15 s.
  - Re-applies `muted` on `volumechange` while it should be muted.
  - Carries out actions. `audio` actions go through `send({ type: AUDIO_CONTROL, op, value })`.

- [ ] **Step 1: Write failing tests** (L = 10 throughout):
  - `start: pause+mute+dim visible, flush, route engine, seek hidden to T, play hidden, countdown 10`.
  - `priming completes when hidden.t ≥ T + L → playVisible, countdown null, dim off`.
  - `countdown counts down: hidden at T+6.2 → countdown 4`.
  - `running drift small: err 0.1 → hiddenRate 0.98` (0.1 × 0.5 = 0.05, clamped to 0.02). `err 0.02 → rate 1`. Rate actions only when the rate changes.
  - `running drift large (1.5 s) → re-prime at visible.t`.
  - `user pause → audio hold true then pauseHidden`. `resume → playHidden then audio hold false`.
  - `user seek during priming re-primes at the new time` (countdown restarts from 10).
  - `user seek while running re-primes`.
  - `hidden ad mid-song flushes and re-primes` (pauseVisible, audio flush, countdown shown while the ad plays; after the ad, priming at visible.t).
  - `visible ad → pauseHidden, route direct, mute off; after ad → priming`.
  - `hidden error in any phase → fallback with reason, mute off, dim off, countdown null, playVisible if it was priming`.
  - `stop → pauseHidden, mute off, dim off, route engine, countdown null`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement `lookahead-core.js` → PASS. Implement `lookahead.js` (DOM, no Node tests). `node --check`.
- [ ] **Step 4: Commit** `feat: look-ahead playback with a hidden embedded copy`.

---

### Task 7: Auto-sync estimator

**Files:** Create `src/lyrics/autosync.js`. Test `test/autosync.test.js`.

**Interfaces — Produces:**
- `class AutoSync { constructor(lines: Line[], opts?); add(frames: Array<{ t: number, v: number }>): void; estimate(): { offset: number|null, state: 'listening'|'tentative'|'locked', confidence: number } }`.
- Constants as in the Global Constraints. The voiced threshold is `max(1e-3, 0.25 × p90(v))`.

- [ ] **Step 1: Write failing tests** with a fixture of 24 lines (3 s each, 1 s gaps), a 20 s instrumental break after line 12, and a synthetic envelope: v = 0.6 when lyric-active at `t − d`, else 0.02, plus seeded noise and 10% frame flips. Feed in 1 s batches, calling `estimate()` after each batch.
  - `recovers d = 12.4 within 0.2 s and locks within 60 s of singing`.
  - `intro shift d = 25 locks correctly`.
  - `follows a mid-song shift`: d = 5 for the first 90 s of video time, then 13 ⇒ after 40 s more, offset ≈ 13 ± 0.2.
  - `holds offset through a 20 s break` (the offset is unchanged during the break).
  - `noise only never locks`.
  - `early onset gives a tentative offset`: feed up to 1.5 s past the first onset with d = 8 ⇒ state `tentative`, offset 8 ± 0.3.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS (also check that each `estimate()` runs in < 20 ms in the test via `performance.now()`).
- [ ] **Step 5: Commit** `feat: estimate lyrics offset from separated vocals`.

---

### Task 8: Content wiring — panel, overlay countdown, auto-sync, first-run switch

**Files:** Modify `src/content/main.js`, `src/content/panel.js`, `src/content/overlay.js`, `src/content/overlay.css`, `dev/overlay-demo.html` (new handlers). Test `test/content.test.js` (extend).

**Interfaces:**
- Consumes: Tasks 4–7.
- Produces:
  - `lyricTime(videoT, autoOffset, manualOffset) -> number` in `main.js` → exported from `src/content/timing.js` for tests.
  - `Overlay.setCountdown(text: string|null)` and `Overlay.setDim(on)`.
  - Panel:
    - `setEngine({ engine, engineState, progress, failReason })` and handler `onEngine('ai'|'classic')`.
    - `setAutoSync({ enabled, state, offset })` and handler `onAutoSync(enabled)`.
    - Status strings:
      - "Downloading AI model 45%", "Starting AI…", "AI ready"
      - "AI unavailable: <reason> — using Classic"
      - "Auto-sync: listening…", "Auto-sync: locked +12.4 s", "Auto-sync needs AI mode"

Behaviour (main.js):
- **When `engineState` becomes `ready` and `params.engine === 'ai'` on a watch page:** send `AUDIO_CONTROL engine 'ai'`, then `Lookahead.start(L)` with countdown text "Getting the backing track ready… N". During warm-up it shows "Starting AI…".
- **Fallbacks** (Lookahead `fallback`, `engineState: failed`, or the panel switched to Classic): stop look-ahead, send `engine 'classic'` and `route 'engine'`, and show the reason.
- **Non-watch page:** look-ahead stops and `route 'direct'`.
- **`VOCAL_ACTIVITY`:** map `epochMs + i × frameSec × 1000` to hidden-copy content time using (Date.now(), hidden.currentTime) samples the Lookahead keeps, then `autoSync.add(frames)`. Run `estimate()` every 2 s. When the result is newly `locked` or changed, set `autoOffset` and send `AUTO_OFFSET_SET`; if a reset manual offset comes back, apply it.
- **Classic mode:** use the stored `autoOffset` (from `LYRICS_AUTO`) with no live estimation.

- [ ] **Step 1: Write failing tests:**
  - `lyricTime subtracts auto and manual offsets`.
  - `lyricTime with null autoOffset uses 0`.
- [ ] **Step 2:** FAIL → implement `timing.js` → PASS. Implement the panel, overlay and main wiring. `node --check`. Browser-check the panel and countdown on `dev/overlay-demo.html` (new `?countdown` mode).
- [ ] **Step 3:** `npm test` → PASS; `node scripts/check-manifest.mjs` → no output.
- [ ] **Step 4: Commit** `feat: wire AI mode, look-ahead countdown and auto-sync into the player`.

---

### Task 9: Owner's Chrome checklist (manual)

- [ ] Reload the extension (`chrome://extensions` → reload).
- [ ] First start on a music video:
  - Classic plays at once, and the panel shows the download percentage.
  - When the download finishes, the video pauses, the countdown runs, and the song continues with AI removal.
  - Picture and sound line up by eye.
- [ ] Pause and resume: instant, still in sync. Seek: the countdown runs again, then it's back in sync.
- [ ] Auto-sync: the panel goes from "listening…" to "locked +N s", and the lyrics match the singing on a video with an intro.
- [ ] Ads: during the visible video's own ad, the ad is heard normally; after it, the countdown runs and it's back in sync.
- [ ] A video that blocks embedding: falls back to Classic with a message.
- [ ] Switch AI → Classic in the panel and back.
- [ ] Note issues. Fix each with a test where the logic is pure. Commit `fix: …`.
