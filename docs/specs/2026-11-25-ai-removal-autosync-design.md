# AI Vocal Removal + Lyrics Auto-Sync — Design (v2)

Date: 2026-11-25
Status: draft (reviewed), awaiting approval
Builds on: `docs/specs/2026-11-25-karaoke-extension-design.md` (v1, merged)

## Intent

The owner tried v1 on real videos. Two things fell short:

1. **Vocal removal quality.** The classic center-cancel engine leaves too much voice. They want AI
   separation.
2. **Lyrics drift.** LRCLIB timings follow the album track, while music videos add intros, skits
   and edits, so the lyrics run early or late. The ±0.5 s buttons work but are tedious. They want
   the lyrics to sync themselves.

They chose (over letting the picture run ~10 s ahead of the sound) to keep **picture, sound and
lyrics all in sync** by feeding the AI from a hidden copy of the video that plays ahead.

## Goals

1. **AI vocal removal** (the default when it can run): a separation model on the GPU (WebGPU,
   via onnxruntime-web) inside the extension, plugged in as a **buffered engine** through the v1
   engine interface.
2. **Look-ahead playback** so the AI's delay is invisible:
   - A hidden, invisible copy of the same video (YouTube's embed player inside the page) plays
     `L` seconds ahead of the visible video and is the only audio source. The visible video is
     muted.
   - The AI output therefore lines up with the visible video. `L` = the pipeline delay reported
     by the audio side (engine latency + audio-context latency).
   - **Start and seek:** the visible video pauses (dimmed) while the hidden copy gets `L`
     seconds ahead. A countdown shows over the video: "Getting the backing track ready… N".
   - **Pause / play:** both pause and resume together, and the audio pipeline holds its buffer,
     so resuming is instant.
   - **Drift:** a sync loop keeps `hiddenTime − visibleTime` at `L`. Small errors are corrected
     by nudging the hidden copy's playback rate; large ones by re-priming.
   - **Ads in the hidden copy:** the visible video waits with the countdown, and the pipeline is
     flushed so no ad audio reaches the speakers. Ads in the visible video: the hidden copy
     waits.
3. **Lyrics auto-sync** from the AI's separated vocals:
   - The worker reports a vocal-activity envelope for each processed chunk.
   - An estimator finds the time shift that best matches "singing heard" with "lyric line
     showing".
   - The overlay applies it: lyric time = `video.currentTime − autoOffset − manualOffset`.
   - It locks at the first sung line (first clear vocal onset after silence) and keeps
     refining, using a sliding window so mid-song edits in the video are followed.
   - The vocals are known `L` seconds before they're heard, so the first line can already be
     right.
   - A locked offset is saved per video, so replays are right from the start.
4. **Fallbacks, said plainly in the panel.** The classic engine is used, with no look-ahead and
   no auto-sync (manual offset only), when any of these happen:
   - the browser can't run the AI (no WebGPU)
   - the model download fails
   - the GPU can't keep up (repeated underruns)
   - the video can't play in the embedded player
5. **Panel additions:**
   - vocal remover AI / Classic switch with status ("Downloading AI model 45%", "AI ready",
     "AI unavailable: … — using Classic")
   - auto-sync on/off with status ("listening…", "locked +12.4 s", "needs AI mode")
   - the manual ±0.5 s stays as a fine-tune on top of auto-sync

## Non-goals

- Low-latency (sub-second) AI. Look-ahead makes it unnecessary.
- Per-word timing correction (auto-sync shifts whole stretches of lyrics, not single words).
- Mobile, other browsers, publishing.
- Keeping backing vocals (the model removes all vocals).

## Anti-goals

- Ad audio or the original vocals leaking to the speakers in AI mode.
- Picture and sound visibly out of sync in AI mode (target: within ~80 ms, corrected
  continuously).
- Auto-sync jumping lyrics around on noise: it only moves when confident.
- Any audio or video data leaving the computer. The only downloads are the model (once) and
  lyrics text.

## Constraints

- **Manifest V3: no remote code.** onnxruntime-web's JS and WASM files are vendored into the
  extension (`vendor/onnxruntime-web/`), and the model weights are downloaded at runtime from
  Hugging Face and cached with the Cache Storage API. Hosts needed: `huggingface.co` and
  `*.hf.co`. The MV3 default CSP already allows `wasm-unsafe-eval`. New permission:
  `unlimitedStorage`.
- npm is now used only to fetch onnxruntime-web once for vendoring. There is still no build step,
  and the extension loads unpacked as before.
- **Same stream ID.** Tab capture gives one stream per start, so switching engines (fallback)
  must happen inside the offscreen document by replacing the worklet node on the same
  `MediaStream`, not by re-capturing.
- **Sharing a page with YouTube.** The embed iframe is same-origin with youtube.com, so the
  content script controls its `<video>` directly through `iframe.contentDocument`, with no
  postMessage API. It must stay rendered (tiny and transparent, not `display:none`) so Chrome
  keeps playing it.
- **Mute fights.** Muting the visible video (`video.muted = true`) must be re-applied if
  YouTube resets it, and restored when karaoke turns off.
- **Our own pause/play.** Pause and play that the extension issues must be told apart from the
  user's, so the sync loop doesn't react to itself.
- Pure logic (sync state machine, auto-sync estimator, resampling, overlap-add chunking,
  envelope) stays in plain modules tested with Node, like v1.

## Approaches considered

| | A. Let the picture lead | **B. Hidden copy runs ahead (chosen)** | C. Low-latency AI |
|---|---|---|---|
| Picture vs sound | ~10 s apart | in sync | in sync |
| Robustness | works on every video | embedding may be blocked; second ad stream; sync loop | no good open model today |
| Waits | ~10 s silence after start/seek | ~10 s countdown at start/seek, pause is instant | none |

The owner chose B. A's mechanics (flush and hold) are a subset of B's.

## Design

### Pieces (new or changed)

```
content script ── LookaheadController (hidden embed iframe, sync loop, countdown)
               ── AutoSync (estimator) ── overlay time
service worker ── relays new messages; stores autoOffset per video
offscreen      ── engine switch (AI ⇄ classic) on the same stream; hold/flush
               ── AI Worker: onnxruntime-web + model, chunked overlap-add,
                  returns instrumental + vocal-activity envelope
```

### Audio side

- **Engine interface, extended.**
  - Buffered engines may be async to create: `await createEngine({ sampleRate, onProgress })`.
    `onProgress({ phase: 'download'|'init', fraction })` drives the panel.
  - `processChunk` may also return `envelope: { frameSec, values: Float32Array }`: vocal RMS
    per frame, frame 0 = the chunk's first sample.
- **AI engine** (`src/audio/engines/ai.js`):
  - Resamples 48 kHz ↔ the model's rate.
  - Runs model segments with overlap and linear crossfade (overlap-add), keeping state across
    chunks.
  - Returns the instrumental (mix − vocals, or the model's instrumental stem) at strength 1,
    blended with the input by `strength`.
  - `latencySamples` must cover one segment, plus overlap, plus the worst expected compute
    time.
- **Worklet host additions:**
  - `{type:'hold', on}`: while held, no input is pushed and no output pulled (outputs silence).
  - `{type:'flush'}`: drops queued and in-flight audio. A generation counter tags chunks, so
    late chunks from before the flush are discarded.
  - Reports underruns.
- **Offscreen additions:**
  - `OFFSCREEN_ENGINE {engineId}` builds a new host node (and worker) on the existing source
    and disconnects the old one.
  - Relays envelopes as `VOCAL_ACTIVITY`, stamped with wall-clock time (epoch ms) for when the
    chunk's first sample entered the worklet. Computed from `AudioContext.getOutputTimestamp()`
    / `currentTime` and `performance.timeOrigin`.
  - Status gains `engine`, `engineState: 'loading'|'ready'|'failed'`, `progress`, `failReason`,
    `underruns`.

### Look-ahead (content script)

> **Update after the first Chrome test:** YouTube refuses embedded players whose host page is
> youtube.com itself (error 152-4), and extension pages can't host embeds either (no referrer,
> error 153). The hidden copy is therefore a same-origin **watch page**
> (`https://www.youtube.com/watch?v=<id>&t=<T>s`) in the hidden iframe, verified to load, play,
> seek and pause while the visible video plays muted. When YouTube moves that page on to another
> video, it counts as ended.

- **Hidden player:**
  - `iframe src = https://www.youtube.com/embed/<id>?autoplay=1&controls=0&playsinline=1&rel=0&start=<T>`.
  - Placed inside `#movie_player` at about 2×2 px, `opacity: 0`, `pointer-events: none`.
  - Its `<video>` (`#movie_player video` inside the iframe document) is driven directly.
    `preservesPitch = false` so small rate nudges don't add time-stretch artifacts.
- **States:** `off → priming → running ⇄ paused`, plus `priming` again on seek or hidden-copy
  ad. `fallback` when the embed fails (error element, or no playable video within 15 s).
- **Priming at time T:**
  1. Pause and dim the visible video at T.
  2. Flush the pipeline.
  3. Set the hidden copy to T and play it.
  4. When `hidden.currentTime ≥ T + L`, play the visible video.
  - The countdown shows `ceil(T + L − hidden.currentTime)`.
- **Sync loop (every 250 ms while running):** `err = (hidden − visible) − L`.
  - `|err| > 1 s`: re-prime.
  - `|err| > 40 ms`: `hidden.playbackRate = 1 − clamp(err × 0.5, −0.02, 0.02)`.
  - otherwise rate 1.
- **Pause:** send `hold on`, then pause the hidden copy. **Play:** play the hidden copy, then
  `hold off`. (The order keeps the error to the message delay of a few tens of ms.)
- **User seek** (`seeking` on the visible video, not caused by us): re-prime at the new time.
- **Ads:** the hidden copy's player root gets `ad-showing` → pause the visible video, flush, and
  wait. Once it ends, re-prime. The visible video's own ad → pause the hidden copy and
  re-prime after.
- All decisions live in a pure reducer, `lookaheadStep(state, observation) → { state, actions }`,
  tested in Node. The DOM wrapper only observes and carries out actions.

### Loading the AI *(builder's call, after review)*

- **First time** (model not cached):
  - Karaoke starts at once on Classic with no look-ahead, and the panel shows "Downloading AI
    model 45%". The 87 MB download starts automatically, because AI is the default.
  - When the model is ready, the extension switches mid-song: the visible video pauses, the
    countdown runs, and the song continues in AI mode. This switch happens once.
- **Later starts** (model cached):
  - The visible video waits behind the countdown, which says "Starting AI…" during warm-up, then
    counts down `L`.
  - Warm-up must finish before priming, because `L` comes from it.
- **AI turned off in the panel:** Classic, no download.

### When we're not in synced playback *(builder's call, after review)*

- **Direct path:** the offscreen graph gains a zero-delay direct path (tab audio → destination)
  next to the engine path, and a `bypass` switch picks between them.
- **When bypass is on:**
  - the visible video's own ads: the visible video is unmuted so the ad plays normally, and the
    hidden copy waits
  - non-watch pages in the karaoke tab
  - Classic mode
- **During the priming countdown:** both paths are silent.
- **Running:** the engine path is on, the direct path silent, and the visible video muted.

### Offsets *(builder's call, after review)*

- **Old offsets:** when auto-sync first locks on a video, any manual offset saved by v1 for that
  video is reset to 0 (it was almost certainly compensating for the intro), and the panel shows
  the new total.
- **Manual offset:** after that, it is a fine-tune on top of the auto offset.
- **Classic mode** (chosen, or after a fallback): the lyrics use the saved auto offset if one
  exists, plus the manual offset. Only live estimation needs AI.

### Auto-sync (content script, pure estimator)

- **Input:** vocal-activity frames mapped to the video's content timeline (wall-clock →
  hidden-copy time, from the content script's own (epoch ms, hidden currentTime) samples) and
  the lyric lines.
- **Grid:** 10 Hz. Voiced = envelope above an adaptive threshold (a fraction of a running high
  percentile).
- **Estimate:**
  - Search shifts `d ∈ [−30 s, +90 s]` in 0.1 s steps.
  - Score = correlation between voiced(t) and lyricActive(t − d), over the most recent 60 s of
    observed audio.
  - **Lock** when the best score beats the best one outside ±1.5 s by a clear margin and at
    least 3 lines' worth of singing has been seen.
  - **Early lock:** the first sustained vocal onset (≥ 0.5 s voiced after ≥ 3 s quiet) with no
    lock yet sets `d = onset − firstLine.start` as a tentative lock.
  - **Switch** to a new d only after it wins on two consecutive estimates (follows mid-song
    edits without jitter).
- **Output:** `{ offset, state: 'listening'|'tentative'|'locked', confidence }`. A locked
  offset is stored per video (`video:<id>.autoOffset`) and used immediately next time.

### Model

**Chosen: HT-Demucs fine-tuned vocals model, fp16, WebGPU build.**

- **File:** `https://huggingface.co/monteslu/htdemucs-ft-webgpu/resolve/main/htdemucs_ft_vocals_safe16.onnx`
  (87,695,109 bytes). One ONNX session.
- **Runtime:** onnxruntime-web, WebGPU execution provider. Pin the version the spike verifies,
  starting with 1.27.0, which is known to run this model.
- **Required session option:** `executionProviders: [{ name: 'webgpu', forceCpuNodeNames: [...] }]`
  with the 16 normalization node names (`/ReduceMean` … `/Div_1`) published on the
  `monteslu/htdemucs-web-onnx` model card. Without it, fp16 produces NaN.
- **I/O ("demucs-web contract"):**
  - Inputs: `mix [1,2,343980]` (44.1 kHz stereo, 7.8 s) and `mag [1,4,2048,336]`.
  - Outputs: `x [1,4,4,2048,336]` (spectrogram branch) and `xt [1,4,2,343980]` (time branch).
  - Stems in order: drums, bass, other, vocals. Vocals = `xt[3] + iSTFT(x[3])`, and
    instrumental = mix − vocals.
- **DSP in JS, ported from demucs-web (MIT), `src/fft.js` / `src/processor.js`:**
  - STFT n_fft 4096, hop 1024, periodic Hann, scaled 1/√4096.
  - Reflect padding of 1536 / 1620, then a center pad of 2048.
  - Keep frames 2..337 and bins 0..2047; channel order [Lre, Lim, Rre, Rim].
  - iSTFT: the inverse of the above, taking 343,980 samples from offset 3584.
  - The radix-2 FFT is enough, since 4096 is a power of two.
- **Streaming:**
  - Fixed 343,980-sample segments with 25% overlap (stride 257,985 samples ≈ 5.85 s), linear
    crossfade.
  - Resample 48 kHz ↔ 44.1 kHz around the model.
  - Only the vocals are taken from the model.
- **Latency:**
  - Chosen at init from a warm-up inference: `L = segment + overlap handling + max(2 s,
    2 × warm-up time)`, expected about 10–12 s.
  - If one segment takes longer than 80% of the stride, the machine can't keep up, and the
    engine reports `failed` ("too slow") so the extension falls back to Classic.
- **Download:**
  - Fetched once with a progress display and stored with the Cache Storage API.
  - Needs host permissions for `huggingface.co` and its CDN (`*.hf.co`); CORS was verified on
    2026-11-25.
  - Needs the `unlimitedStorage` permission.
- **Fallback model if the spike shows ft-fp16 too slow or broken:** `monteslu/htdemucs-web-onnx`,
  the 21-piece base HT-Demucs (126 MB, measured ~22× real time on a mid-range GPU, short GPU
  bursts). The engine interface hides the difference.
- **License:** the Demucs code is MIT. The author describes the weights' license as unclear,
  "for scientific purposes". Acceptable for this personal prototype; the extension must not be
  published with this model. (UVR MDX-Net Inst_HQ_3 is the alternative if that ever matters.)

**Spike first** *(checkpoint; builder's call on the bar, after review).*

- **The test:** before the full build, a dev page (`dev/ai-demo.html`) runs the model on the
  owner's Mac (in the built-in browser if it has WebGPU, otherwise in Chrome) on a stereo test
  clip.
- **Pass:**
  - (1) no NaN or Inf in the outputs
  - (2) the separated vocals carry most of the center-panned voice: the vocals-to-mix energy
    ratio is clearly higher in sung stretches than in instrumental ones, and the owner can
    listen on the demo page
  - (3) median time per segment ≤ 50% of the stride (≤ ~2.9 s)
- **If the fine-tuned fp16 model fails:** try the 21-piece base model next (planned at that
  point, with its manifest-driven chain runner).
- **If both fail:** stop and report to the owner before building look-ahead or auto-sync. Both
  are pointless without a working AI.

## Testing

- **Node tests:**
  - `lookaheadStep` (start, prime complete, drift nudge, big drift re-prime, pause/resume
    ordering, user seek, hidden-copy ad, visible ad, embed failure → fallback)
  - AutoSync (synthetic vocals from lyric lines shifted by d with noise: recovers d within
    0.2 s; intro shift; mid-song shift followed; no lock on random noise; early onset lock)
  - resampler round trip
  - overlap-add chunker with an identity "model" (output = input delayed by `latencySamples`)
  - envelope computation
  - hold/flush in ChunkBridge
- **Browser dev page** (`dev/ai-demo.html`): runs the AI worker on a short local test clip,
  plays vocals/instrumental, shows time per segment. Used to verify the model and its speed in
  real Chrome.
- **Manual in Chrome on YouTube:**
  - start/seek countdown, pause/resume, picture/sound sync by eye
  - ads, embed-blocked video → classic fallback
  - auto-sync locking on a video with a long intro

## Left to the builder

- Countdown styling.
- Exact adaptive-threshold constants (within the tests' bounds).
- Overlap amount and crossfade shape.
- Hidden iframe size, as long as Chrome keeps it playing.
- Status wording beyond the strings above.
