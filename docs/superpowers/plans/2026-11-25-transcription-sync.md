# Transcription-Assisted Lyrics Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transcribe the separated vocals on the Mac with Whisper and use matches against the lyrics text as anchors, so auto-sync locks onto the right part of the song.

**Architecture:**
- The AI engine also returns a 16 kHz mono copy of each chunk's vocals when the chunk has real singing.
- The offscreen document forwards it to a transcriber Worker (transformers.js + whisper-small, WebGPU) and relays the text, with its capture time, to the tab.
- The content script maps the text to video time and matches it against the lyric lines (pure matcher). An accepted match becomes an anchor that restricts AutoSync's search.

**Tech Stack:** transformers.js 4.3.2 (vendored, with onnxruntime-web 1.31 asyncify WASM), `onnx-community/whisper-small` (encoder fp16, decoder q4), WebGPU, Node `node:test`.

**Spec:** `docs/specs/2026-11-25-transcription-sync-design.md` (spike results in commit `1b3ad6d`)

## Global Constraints

- Everything stays on the Mac. Model files come from `huggingface.co` (already permitted) and are cached by transformers.js.
- **Transcription input:**
  - Only chunks with ≥ 1.5 s of voiced envelope (> 0.01 RMS) are transcribed.
  - Input is 16 kHz mono (mean of L/R), via `resample` from `src/audio/ai/dsp.js`.
- **Language hint from the lyrics' script:** Hangul → `korean`, Hiragana/Katakana → `japanese`, Han → `chinese`, otherwise `english`.
- **Matcher:**
  - Normalization: NFKC, lower case, remove `[\p{P}\p{S}\s]`.
  - Similarity: Dice over character bigrams.
  - Windows: 1–3 consecutive lines.
  - Accept when best ≥ 0.25 and best − (best non-overlapping window) ≥ 0.1.
- **Anchor:**
  - `d = (videoStart + videoEnd)/2 − (albumStart + albumEnd)/2`, where album times are the window's first-line start and last-line end, and video times are the chunk's mapped start and end.
  - Repeated text: among windows within 0.05 of the best, prefer the one whose `d` is closest to the current region's `d` (or the earliest, if there's no region).
- **Region:**
  - Two anchors agreeing within 4 s form a confirmed region at their mean `d`.
  - AutoSync then searches only `region ± 4 s`, and the onset first-guess is disabled once any anchor exists.
  - A new confirmed region more than 4 s away replaces the old one.
- **Back-pressure:** at most one transcription in flight plus one queued; a newer chunk replaces the queued one.
- Commits: one per task, ending with the Co-Authored-By line.

## Review Focus

1. **Whisper hallucination on near-silent chunks** (e.g. "Thank you for watching"). It must never become an anchor. Pinned by `matcher rejects text unrelated to the lyrics` (Task 1).
2. **Repeated choruses.** The anchor must go to the occurrence consistent with the current region, not the first one in the song. Pinned by `repeated chorus picks the occurrence nearest the region` (Task 1).
3. **A single wrong anchor.** It must not move the lyrics on its own; a region needs two agreeing anchors. Pinned by `one anchor alone does not move the search` (Task 2).
4. **Lyrics without text** (lines with empty text). The matcher must not crash or match. Pinned by `empty lines are ignored` (Task 1).
5. **Transcriber model failing to load.** Auto-sync keeps working from loudness alone, and the panel says so. Pinned in Task 4's manual check (status shows "Transcription unavailable").

---

### Task 1: Lyrics text matcher

**Files:** Create `src/lyrics/match.js`. Test `test/match.test.js`.

**Interfaces — Produces:**
- `normalizeText(s) -> string`
- `similarity(a, b) -> number` (0..1)
- `languageHint(lines) -> 'korean'|'japanese'|'chinese'|'english'`
- `matchTranscript(text, lines, { hintD = null, videoMid = null } = {}) -> null | { from, to, score, second, albumStart, albumEnd }`
  - `lines` are `{ start, end, text }`.
  - `hintD` is used to choose among near-equal repeated windows, via `videoMid − windowMid`.

- [ ] **Step 1: Failing tests:**
  - `normalizes punctuation, spaces and case (Hangul and Latin)`
  - `matches the right English window`
  - `garbled Korean still picks the right line` (use the spike's real transcripts, e.g. "오늘 밤 감위로 고시" → line 0)
  - `overlapping windows don't count as rivals` (English "I keep on walking down the empty avenue. Every window" → accepted)
  - `matcher rejects text unrelated to the lyrics` ("Thank you for watching", "음악" → null)
  - `repeated chorus picks the occurrence nearest the region`
  - `empty lines are ignored`
  - `languageHint`
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5: Commit** `feat: match transcriptions to lyric lines`.

### Task 2: Anchors in AutoSync

**Files:** Modify `src/lyrics/autosync.js`. Test `test/autosync.test.js`.

**Interfaces — Produces:**
- `AutoSync.addAnchor({ d }) -> void`
- `estimate()` also returns `region: number|null` and `anchors: number`.
- Behaviour: Global Constraints "Region".

- [ ] **Step 1: Failing tests:**
  - `one anchor alone does not move the search`
  - `two agreeing anchors restrict the lock to region ± 4 s` (synthetic song where loudness alone prefers a wrong shift)
  - `anchors disable the onset first guess` (Gee replay with an anchor pair at d ≈ 25.9 → no tentative 21.4)
  - `a new region far away replaces the old one`
  - All existing AutoSync tests still pass.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5: Commit** `feat: transcription anchors steer auto-sync`.

### Task 3: Vocals for transcription and the transcriber worker

**Files:**
- Modify: `src/audio/engines/ai.js`, `src/audio/engine-worker.js`, `src/offscreen/offscreen.js`, `src/shared/messages.js`, `src/background/service-worker.js`.
- Create: `src/audio/transcriber-worker.js`.
- Test: `test/ai-engine.test.js`.

**Interfaces — Produces:**
- `processChunk` returns `speech: Float32Array|null` (16 kHz mono vocals when voiced ≥ 1.5 s).
- Worker → offscreen `{ type: 'speech', audio, contextTime, outputDelaySamples, sampleRate, durationSec }`.
- **Transcriber worker:**
  - `init {}` loads the model and posts `progress` / `ready` / `failed`.
  - `transcribe { id, audio, language }` → `{ type: 'text', id, text }`.
- **Messages:**
  - `OFFSCREEN_CONTROL` op `'language'` (value from `languageHint`).
  - New `TRANSCRIPT { epochMs, durationSec, text }` (offscreen → SW → tab).
- **Status:** gains `asrState: 'loading'|'ready'|'failed'|null`, `asrProgress`, `asrFailReason`.

- [ ] **Step 1: Failing tests:** `speech is returned only for voiced chunks, at 16 kHz`.
- [ ] **Step 2:** FAIL → implement `ai.js` → PASS.
- [ ] **Step 3:** Implement the workers, offscreen and relays. The offscreen document starts the transcriber when the AI engine is ready, and applies the back-pressure rule. `node --check`.
- [ ] **Step 4: Commit** `feat: transcribe separated vocals on-device`.

### Task 4: Content wiring, panel, end-to-end check

**Files:** Modify `src/content/main.js`, `src/content/panel.js`, `src/content/sync-report.js`.

**Behaviour:**
- **On lyrics load:** send `AUDIO_CONTROL language`.
- **On `TRANSCRIPT`:**
  - Map `epochMs` and `epochMs + durationSec·1000` to hidden-copy content time.
  - Run `matchTranscript` (hint = current region or offset).
  - If accepted, call `autoSync.addAnchor({ d })`.
- **Panel:** "Transcription: downloading 40%" / "matched N lines" / "unavailable: reason".
- **Sync report:** includes anchors and transcripts (text truncated to 80 chars).
- **End-to-end check:** run `dev/asr-demo.html` to confirm nothing regressed. Then the owner checks "Gee" in Chrome.

- [ ] **Step 1:** Implement. `node --check`, `npm test`, `node scripts/check-manifest.mjs`.
- [ ] **Step 2: Commit** `feat: transcription status and anchors in the player`.
