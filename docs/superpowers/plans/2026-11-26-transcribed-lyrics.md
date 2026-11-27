# Lyrics from Transcription Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When no lyrics are found, or the user chooses to after the lyrics don't match, show lyrics transcribed on the Mac by Whisper, syllable-timed by the existing timing model.

**Architecture:** Transcript text per sung chunk becomes lyric lines in video time (shift 0), appended as transcripts arrive. The existing `LiveTiming` aligner times them (its main and placement passes), and the existing live display path (`displayLines` → `buildSchedule` → overlay) shows them. A "transcription mode" flag in the content script decides where transcripts go and what the offscreen document runs.

**Tech Stack:** Chrome MV3 extension, plain ES modules, `node --test`, transformers.js Whisper-small and MMS aligner (existing workers).

**Spec:** `docs/superpowers/specs/2026-11-26-transcribed-lyrics-design.md`

## Global Constraints

- Audio never leaves the Mac; transcripts are not saved or sent anywhere (no service-worker storage, no LRCLIB).
- The user is asked before switching away from found lyrics; only "no lyrics found" switches on its own.
- Mismatch offer: AI timing on, ≥ 30 s of singing heard by the timing model (`live.heardSec`), no agreed shift (`live.shift === null`) and fewer than 2 lines timed.
- Transcript lines split at sentence punctuation (`.!?。！？,，、`) or at most 40 characters.
- Panel copy: offer "Lyrics don't seem to match — use transcription?"; source "Lyrics: transcribed (may contain mistakes)"; buttons "Use transcription" / "Back to lyrics".
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Seeking back in transcription mode: lines already transcribed stay and show at their times; no duplicate lines when the same chunk is transcribed again.
2. Switching back to lyrics mid-song restores the found lyrics' timing and auto-sync state (nothing from the transcript lines leaks into `st.live` / auto-sync).
3. A new video while in transcription mode starts fresh (mode off unless that video has no lyrics).
4. Whisper returning an empty or bracketed-only text ("[Music]", "(instrumental)") adds no line.
5. The GPU guard: when separation already takes over 60% of each chunk (`ASR_MAX_LOAD`), the panel says transcription isn't available instead of silently showing nothing.

---

### Task 1: LiveTiming can grow its lines

**Files:**
- Modify: `src/lyrics/align/live.js` (constructor; new `appendLines`)
- Test: `test/align.test.js`

**Interfaces:**
- Produces: `LiveTiming#appendLines(lines: Array<{ start, end, text }>): void` — extends `this.lines`, `this.units`, `this.norm` using the `han`/`skipBrackets` given to the constructor (store them as `this.han`, `this.skipBrackets`). Indexes of existing lines are unchanged.

- [ ] **Step 1: Write the failing test** `'lines appended later are timed like the first ones'`: build `new LiveTiming(LINES.slice(0, 3))`, set `live.shifts = [21, 21, 21]`, call `live.appendLines(LINES.slice(3))`, feed emissions for all `LINES` at d = 21 over 20–50 s, `run()`; assert `live.lines.length === LINES.length` and `Math.abs(live.timed.get(4).start - (LINES[4].start + 21)) < 0.1`.
- [ ] **Step 2:** `npm test` — the new test fails (`appendLines is not a function`).
- [ ] **Step 3:** Implement `appendLines` as above.
- [ ] **Step 4:** `npm test` — all pass.
- [ ] **Step 5:** Commit `feat(ai timing): lines can be added to the timing model as they arrive`.

### Task 2: Transcript text → lyric lines

**Files:**
- Create: `src/lyrics/transcribed.js`
- Test: `test/transcribed.test.js`

**Interfaces:**
- Produces: `transcriptLines(text: string, t1: number, t2: number): Array<{ start, end, text, breakBefore: false }>` — the sung span [t1, t2] (video time) shared among the pieces in proportion to their visible character counts; empty array for text that is empty or only bracketed (`[…]`, `(…)`, `♪`).
- Produces: `class TranscribedLyrics { lines; add({ t1, t2, text }): Array<line> }` — appends `transcriptLines(...)` unless a line already covers that span (any existing line whose midpoint lies in [t1, t2]: the chunk was transcribed before, e.g. after a seek back); returns the lines added. `lines` stays sorted by start (a chunk transcribed after a seek forward may come before older ones in time — insert in order; return value lists the added ones; callers rebuild).

- [ ] **Step 1: Write failing tests:**
  - `'a transcript splits at punctuation and shares the sung span by length'`: `transcriptLines('Hello there, how are you?', 10, 15)` → 2 lines, texts `'Hello there,'` and `'how are you?'`, first starts 10, last ends 15, boundary at 10 + 5 × 11/22.
  - `'long text without punctuation splits at word boundaries, at most 40 characters'`.
  - `'Chinese transcripts split at ，。'`: `transcriptLines('明年今日，未見你一年', 0, 4)` → 2 lines.
  - `'noise transcripts add nothing'`: `'[Music]'`, `'(instrumental)'`, `'♪'`, `'  '` → `[]`.
  - `'the same chunk transcribed again adds no lines'`: `add` the same span twice → second returns `[]`, `lines.length` unchanged.
- [ ] **Step 2:** `npm test` — fails (module missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` — all pass.
- [ ] **Step 5:** Commit `feat(lyrics): lyric lines from transcripts`.

### Task 3: Offscreen runs transcription for lyrics

**Files:**
- Modify: `src/offscreen/offscreen.js` (`AUDIO_CONTROL` ops; `queueSpeech`; `language`)
- Modify: `src/audio/transcriber-worker.js` (language may be omitted: Whisper detects it)

**Interfaces:**
- Consumes: existing `op: 'transcribe'` / `op: 'aitiming'` / `op: 'language'`.
- Produces: `op: 'language', value: null` → `s.asr.language = null` (was: defaults to `'english'`); the worker passes `language` only when set. New `op: 'asrlyrics', value: boolean` → `s.asr.forLyrics`: while true, `queueSpeech` keeps a FIFO of up to 3 waiting chunks instead of replacing the waiting one (transcripts are the lyrics now; dropping one loses a line).

- [ ] **Step 1:** Implement the two changes. The content script keeps sending `transcribe: true` and `aitiming: true` in transcription mode (Task 4); `startTranscriber`'s existing `ASR_MAX_LOAD` guard and `failReason` stay as they are.
- [ ] **Step 2:** `npm test` — all pass (no offscreen unit tests; `node --check src/offscreen/offscreen.js src/audio/transcriber-worker.js`).
- [ ] **Step 3:** Commit `feat(offscreen): transcription for lyrics keeps every chunk; language may be detected`.

### Task 4: Transcription mode in the content script

**Files:**
- Modify: `src/content/main.js` (state, `applyLyrics`, `sendAnalysisWanted`, `onTranscript`, `runAutoSync`/`runLiveTiming`, `refreshStatus`, sync report source)
- Modify: `src/content/sync-report.js` only if `source` needs the new value (`'transcription'`)

**Interfaces:**
- Consumes: Task 1 `appendLines`; Task 2 `TranscribedLyrics`; Task 3 ops.
- Produces (state): `st.transcribed: TranscribedLyrics|null` (non-null = transcription mode); `st.found: { res, mayNotMatch }|null` (the found lyrics, to go back to); `st.mismatch: boolean`; `st.mismatchDismissed: boolean` (per video).
- Produces (functions): `enterTranscription()`, `leaveTranscription()` (re-runs `applyLyrics(st.found.res, st.found.mayNotMatch)`).

Behaviour:
- `applyLyrics` stores `st.found`, clears mode flags; if `lines.length === 0` and the AI remover is wanted, calls `enterTranscription()`.
- `enterTranscription`: `st.lines = []`, `st.transcribed = new TranscribedLyrics()`, `st.live = new LiveTiming([], { han })` with `shifts = [0, 0, 0]`, `st.autoSync = null`, `st.autoOffset = 0` (so `waitingForSync` is false), overlay schedule empty, `st.lyricsSource = 'transcription'`, panel source line per Global Constraints; sends `language: null`, `asrlyrics: true`, `transcribe: true`, `aitiming: true`.
- `onTranscript` in mode: maps the chunk's sung span to video time as today, `added = st.transcribed.add(...)`; if any: `st.lines = st.transcribed.lines`, `st.live.appendLines(added)` — **appended lines must keep indexes**: if `add` inserted before existing lines (seek forward then back), rebuild `st.live` from `st.transcribed.lines` keeping its frames (copy `frames`, `kMax`, `V`, `heardFrames`) and clear `st.shown`; then `updateLiveSchedule()`, `overlay.setSchedule(buildSchedule(st.lines))` when not in live mode yet.
- `runLiveTiming` in mode: `hintD` 0.
- `runAutoSync`: skipped in mode (no auto-sync); outside mode, sets `st.mismatch` per Global Constraints (once true it stays true for the video unless dismissed).
- `sendAnalysisWanted`: `aitiming: has && aiTiming || mode`, `transcribe: (has && autoSync && !aiTiming) || mode`, plus `asrlyrics: mode`.
- New video: mode off, `st.mismatchDismissed = false`.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `node --check src/content/main.js`; `npm test` — all pass.
- [ ] **Step 3:** Commit `feat: transcription mode — lyrics from what's sung when none are found`.

### Task 5: Panel controls

**Files:**
- Modify: `src/content/panel.js` (markup, `setStatus`, handlers `onTranscription(on: boolean)`, `onDismissMismatch()`)
- Modify: `src/content/main.js` (wire handlers; pass `mismatch`, `transcribing`, `canGoBack` to `setStatus`)
- Modify: `dev/overlay-demo.html` (demo handlers, `?transcription` state)

**Interfaces:**
- Consumes: Task 4 `enterTranscription` / `leaveTranscription`.
- Produces: `setStatus({ ..., mismatch: boolean, transcribing: boolean, canGoBack: boolean, asrState, asrFailReason })` — shows the offer line with "Use transcription" and "No" buttons when `mismatch && !transcribing`; a "Use transcription" button in the lyrics group whenever lyrics are loaded and not transcribing; "Back to lyrics" when `transcribing && canGoBack`; "Transcription isn't available: <reason>" when transcribing and `asrState === 'failed'`.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Open `dev/overlay-demo.html?transcription` in the browser pane (`preview_start` `dev-static`): the buttons show and log their handlers; no console errors.
- [ ] **Step 3:** `npm test` — all pass.
- [ ] **Step 4:** Commit `feat(panel): use transcription / back to lyrics`.

### Task 6: Final check

- [ ] `npm test` all pass; `node --check` every changed source file.
- [ ] Review the whole diff against the spec's goals and the Review Focus list.
- [ ] Tell the user what to try in Chrome (a video with no lyrics; a mismatched one), and that it isn't verified there.
