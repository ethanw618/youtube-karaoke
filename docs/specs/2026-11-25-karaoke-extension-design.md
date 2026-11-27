# YouTube Karaoke Chrome Extension — Design (v1 prototype)

Date: 2026-11-25
Status: draft, awaiting approval

## Intent

The owner just bought a microphone and wants real karaoke at home from any YouTube
music video: the singer's voice removed, their own voice amplified through the
speakers with some reverb, and Hong Kong KTV-style lyrics drawn on top of the video.
It's a personal prototype, loaded into Chrome unpacked, used on the owner's Mac
(Windows should work too since it's all browser code).

## Goals

1. One click on the toolbar icon turns karaoke mode on/off for the current YouTube tab.
2. **Vocal removal**: the tab's audio is captured and the center-panned lead vocal is
   cancelled while the bass/kick (low end) is kept. A strength slider blends the
   original back in.
3. **Mic monitoring**: the mic is played through the default output with adjustable
   volume and reverb, with the lowest delay Chrome allows. Mic can be turned off.
4. **HK-style lyric overlay** drawn over the video inside YouTube's player, so it also
   works in theater mode and fullscreen:
   - two lines at the bottom; upper line left-aligned, lower line right-aligned;
     they alternate (line 1 upper, line 2 lower, line 3 replaces line 1 once line 1
     is done, and so on)
   - white text with thick dark outline; the sung part sweeps in blue with a white
     outline, left to right
   - countdown dots before the first line and after instrumental breaks (see
     Overlay details)
   - optional dark band at the bottom to hide lyrics burned into the video
5. **Lyrics source**: automatically search LRCLIB (free, no key) using the cleaned-up
   video title; pick the result with synced lyrics whose duration is closest to the
   video's. A search box lets the owner pick a different result. Choice and timing
   offset are remembered per video.
6. **Timing offset** buttons (±0.5 s, and a reset), because music videos often have
   intros or skits that the album timing doesn't.
7. **Swappable vocal-removal engine** (owner's condition for choosing approach A):
   the audio pipeline talks to the vocal remover through a small engine interface so
   an AI separation engine can replace the classic one later without touching the
   capture, mic, or lyrics code.

## Non-goals (v1)

- AI vocal separation itself (only the slot for it).
- Per-character timing from the actual voice (needs the AI engine's vocal track).
  v1 spreads each line's time evenly across its characters.
- Delaying the video to match a buffered audio engine (needed only for AI later).
- Duet colors, pitch scoring, recording, key change.
- Phones, other browsers, publishing to the Chrome Web Store.
- Sources other than youtube.com watch pages.

## Anti-goals (would be a failure even if it "works")

- Mic delay noticeable enough to throw off singing in normal setups (wired output).
- Breaking YouTube's normal player: ads, controls, seeking and captions keep working.
- Sending audio anywhere. All processing stays on the computer; the only network call
  is the lyrics lookup (song title text only).

## Constraints

- Chrome Manifest V3. Tab audio comes from `chrome.tabCapture` and is processed in an
  **offscreen document** (service workers can't run Web Audio). Capturing a tab mutes
  its normal output, so the offscreen page must play the processed audio itself.
- Offscreen documents can't show the mic permission prompt. A one-time **setup page**
  (opened on install, reachable from the panel) asks for mic access, which then
  applies to the whole extension.
- Classic cancellation only works on stereo mixes with a centered vocal. Mono videos
  must be detected and the owner told vocal removal won't work on them.
- Speakers + mic in the same room can howl. v1 has no feedback suppression; the setup
  page recommends headphones or keeping the mic away from the speakers. Bluetooth
  output adds large delay; the setup page says so.
- No build step: plain JavaScript ES modules, loadable via "Load unpacked".

## Approaches considered

| | A. Classic center-cancel, bass kept | B. AI separation from day one |
|---|---|---|
| Quality | Faint vocals and vocal reverb remain; center-panned snare also drops | Much cleaner |
| Delay | Near zero; video needs no delay | Needs a 1–2 s buffer and a matching video delay |
| Effort | Days; works end to end quickly | Much larger: model on GPU, buffering, license check |

**Chosen: A**, on the condition that the engine can be swapped for AI later. The engine
interface below exists for exactly that.

## Design

### Pieces

```
toolbar icon ─► service worker ──(stream id)──► offscreen document
                    ▲   │                          ├─ tab audio ─► vocal-cancel worklet ─► mix ─► speakers
                    │   │                          └─ mic ─► gain ─► reverb ─┘
content script (youtube.com) ◄─ lyrics fetch ─┘
  ├─ lyric overlay inside #movie_player
  └─ control panel (strength, mic volume, reverb, mic on/off, offset, lyrics search, band)
```

- **Service worker**: handles the toolbar click (gets the tab stream id, creates the
  offscreen document, tells the content script karaoke is on), relays messages between
  content script and offscreen page, fetches lyrics from LRCLIB, stores per-video
  settings in `chrome.storage.local`.
- **Offscreen document**: one `AudioContext` with `latencyHint: "interactive"`.
  - Tab path: tab stream → `AudioWorkletNode` running the current engine → output.
  - Mic path: `getUserMedia` with echo cancellation, noise suppression and auto gain
    **off** → gain → dry + `ConvolverNode` reverb (impulse generated in code, no audio
    files) → output.
  - Reports the engine's latency and a mono warning back to the content script.
- **Content script** (youtube.com): overlay and control panel; reads
  `video.currentTime` every animation frame; handles YouTube's in-page navigation
  (new video → new lyrics lookup) without a page reload.
- **Setup page**: mic permission, a mic level meter, the headphone/Bluetooth advice.

### Engine interface (the swap point)

*(Builder's call, after review: an AI engine can't run inside an AudioWorklet — it needs
WebGPU/ONNX, big windows and async results — so v1 builds a host that supports both
kinds of engine now.)*

The audio worklet is an **engine host**. It supports two engine kinds behind one
config (`{ kind, module, params }`):

- **Inline engine** (runs on the audio thread, zero added delay): exports
  `process(inL, inR, outL, outR, params)` for one 128-sample block, synchronous. The
  classic engine is inline.
- **Buffered engine** (runs in a dedicated Worker the offscreen page starts): exports
  `async processChunk({ left, right, sampleRate }, params)` → `{ left, right }` for
  chunks of a fixed size it declares (`chunkSize`), plus `latencySamples`. The host
  streams input blocks to the Worker over a `MessagePort`, receives processed chunks,
  and plays them out from a ring buffer with a fixed delay of `latencySamples`
  (outputs silence until primed; if a chunk is late, repeats silence and counts an
  underrun). No SharedArrayBuffer, so no cross-origin-isolation setup is needed.

Both kinds take `params.strength` 0–1. The host reports the active engine's
`latencySamples` to the content script, and the overlay subtracts
`latencySamples / sampleRate` from the video time so lyrics follow what you hear.
Delaying the video to match a buffered engine is future work.

To prove the swap works, v1 ships a **test buffered engine** (the classic algorithm
running in a Worker with 1 s of declared delay), selectable from a hidden dev setting,
plus an automated test of the ring-buffer/chunking logic.

### Classic engine (v1)

Mid/side with a crossover: split the stereo signal at ~150 Hz. Below it, pass the
original through untouched (keeps bass and kick). Above it, output only the side
signal (L−R)/2 on the left and its negative on the right, which removes anything
equal in both channels (the lead vocal). `strength` blends this with the original.
Mono detection: if left and right stay almost identical (correlation > 0.98) for
~3 s while there is sound, raise the mono warning.

### When karaoke mode stays on

*(Builder's call, after review.)*

- Karaoke mode belongs to one tab. Moving between videos in that tab keeps it on and
  loads the new video's lyrics.
- On a non-watch page in that tab (home, search, Shorts): the overlay and panel hide,
  the mic is muted, and tab audio plays through unprocessed. Everything resumes on the
  next watch page.
- Page reload, leaving youtube.com, closing the tab, or clicking the icon again →
  karaoke off: capture stops, mic released, offscreen document closed.
- Clicking the icon on a second tab while it's on elsewhere switches it: off in the
  first tab, on in the new one (Chrome allows one offscreen document per extension).

### Lyrics

- Title cleanup: take the video title, drop bracketed parts and common tags (Official
  MV, Music Video, Lyric Video, 官方, MV, HD, 4K…), split on " - " / "–" / "|" / 《》
  into artist and song when possible.
- LRCLIB `/api/search`; keep results with synced lyrics. *(Builder's call, after
  review: no hard duration cutoff, since MVs often run 20–60 s longer than the album
  track.)* Score each result: prefer tracks where the video is 0–90 s **longer** than
  the track (an intro/skit), then closest duration overall. Always auto-pick the best
  synced result; if the video is shorter than the track or more than 90 s longer,
  show a small "lyrics may not match this video" note in the panel. A manual pick
  from the search box is used as-is. No synced results → "no lyrics found" plus the
  search box.
- LRC parsing: `[mm:ss.xx]` timestamps; multiple timestamps per line supported; empty
  lines mark gaps. A line ends when the next one starts, capped at 8 s.
- Per-character sweep: even split of the line's time across its non-space characters.

### Overlay details

- Font: bold Traditional Chinese system font (PingFang HK on Mac, Microsoft JhengHei
  on Windows), size scales with player height.
- A line shows in its slot as soon as the line two before it has finished, and stays
  until it's replaced.
- **Instrumental breaks** (confirmed by owner): a break is an empty LRC line, or a gap
  of ≥ 5 s between one line's start-plus-duration and the next line's start. The
  song's start counts as a break too.
  - During a break, the last sung line stays ~1 s after it finishes, then the
    screen clears.
  - The next two lines appear 4 s before singing resumes. Four countdown dots sit
    just above the upper-left line and disappear one per second.
  - After a break, alternation restarts with the upper-left slot.
- Overlay elements don't block clicks on the player except the panel itself.

## Testing

- Automated (Node's built-in test runner, no dependencies): title cleanup, LRC parsing,
  result picking, the line/slot schedule and sweep progress, and the classic engine on
  synthetic signals (a centered tone is removed; a side-panned tone and a 60 Hz bass
  tone survive; strength 0 passes audio through unchanged).
- Manual: load unpacked, play a stereo Cantopop MV and an English MV; check vocals drop,
  mic is heard with reverb, overlay alternates and sweeps in sync, fullscreen works,
  offset buttons work, a mono video shows the warning.

## Left to the builder

File layout, exact panel styling, reverb impulse shape, exact crossover filter type,
keyboard shortcuts (if any), how the panel is collapsed/expanded.
