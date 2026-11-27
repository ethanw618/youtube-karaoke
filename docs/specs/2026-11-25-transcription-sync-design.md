# Transcription-Assisted Lyrics Sync — Design (v3)

Date: 2026-11-25
Status: draft, awaiting approval
Builds on: `docs/specs/2026-11-25-ai-removal-autosync-design.md` (v2: AI removal, look-ahead,
loudness-based auto-sync)

## Intent

Loudness-based auto-sync can't tell *what* is being sung. On a real music video (Girls'
Generation "Gee", 24 s skit intro), it first took separation hiss, then an ad-lib, for the first
lyric line, and the lyrics jumped around before locking correctly. The hiss is fixed. The owner
asked for sync driven by a transcription of the singing, running on their Mac (no cloud).

## Goals

1. Transcribe the separated vocals on the Mac with Whisper (open model, multilingual), on the GPU.
2. Match each transcription against the known lyrics text to learn **which lines are being sung,
   and when**, and use that to:
   - stop ad-libs, spoken skits and intros from being taken for the first line;
   - choose the right occurrence of a repeated chorus;
   - follow edits in the video (inserted scenes, cut verses).
3. Keep the loudness-based estimator for the fine timing (±0.1 s), but only search near where
   the transcription says the song is.
4. Everything stays on the Mac: one more model download, no audio leaves the computer.

## Non-goals

- Word-by-word timing from Whisper. Its word timestamps are unreliable in the browser today
  (transformers.js issues #820, #1358, #1590). Word timing still comes from LRCLIB.
- Showing the transcription to the user, or correcting the lyrics text.
- Cloud transcription.

## Anti-goals

- Whisper's invented text during instrumentals moving the lyrics. Only chunks with real singing
  are transcribed, and only clear matches count.
- Transcription slowing the vocal remover into underruns. It runs at lower priority and is
  skipped when behind.

## Approach

**Hybrid — coarse anchors from transcription, fine timing from loudness.**

- For each ~5.85 s chunk the AI already processes (about 10 s before it's heard), the
  separated vocals are downsampled to 16 kHz mono and transcribed in a separate Worker, but
  only if the chunk contains enough singing (≥ 1.5 s voiced at the auto-sync threshold).
- The text is normalized (Unicode NFKC, lower case, no punctuation or spaces) and compared with
  windows of 1–3 consecutive lyric lines using character-bigram similarity (Dice), which works
  for Hangul, CJK and Latin alike.
- A match above 0.5 similarity, clearly better than the next-best window (by ≥ 0.15), is an
  **anchor**: the chunk's video time ↔ that window's album time, giving a coarse shift
  `d ≈ chunk middle − window middle` (accurate to a few seconds).
- **Repeated text** (choruses) yields several candidate windows: take the one whose shift is
  closest to the current or previous anchor; the first anchor takes the earliest occurrence.
- Two anchors agreeing within 4 s make a **confirmed region**. Auto-sync then searches only
  `d ± 4 s`: it cannot lock outside it, and the loudness-based first guess (onset rule) is
  ignored once any anchor exists.
- A new confirmed region more than 4 s away from the current one (an edit in the video) moves
  the search there.

**Alternatives considered:**
- *Word-level alignment from Whisper timestamps*: most precise in theory, but unreliable in the
  browser today, and Whisper's timestamps on singing are weak (Mandarin pop study).
- *Transcription only (no loudness)*: chunk-level anchors are only accurate to a few seconds.
  The loudness match gives the last 0.1 s.

## Model and runtime

- **Library:** transformers.js (Hugging Face), pinned version, vendored like onnxruntime-web,
  with its own onnxruntime-web WASM files pointed at extension-local paths (MV3 forbids CDN
  code).
- **Model:** `onnx-community/whisper-base` (multilingual), quantized for size. A spike decides
  between base and small on the owner's Mac by speed and match rate.
- **Language:** a hint from the lyrics' script (Hangul → ko, kana → ja, Han → zh, else en),
  so Whisper doesn't have to guess on short sung clips.
- **Placement:** a dedicated module Worker in the offscreen document, next to the separation
  worker. The separation worker posts each chunk's vocals (16 kHz mono) and capture timestamp.
- **Download:** cached like the separation model, with progress in the panel ("Downloading
  transcription model 40%").

## Spike first (checkpoint)

A dev page runs separation plus Whisper on a test clip in the built-in browser:
- speech made with macOS `say` in English and Korean, mixed with synthetic music;
- plus, optionally, a song file the owner picks.

**Pass:**
- median transcription time per chunk ≤ 1.5 s, on top of separation;
- every voiced chunk matches its true lyric window (similarity ≥ 0.5) in the synthetic test.

If base fails on quality, try small; if neither is fast enough, stop and report.

## Testing

- **Node:** text normalization (Hangul, Latin, CJK); bigram similarity; window matching
  (picks the right lines; rejects unrelated text and short noise); repeated-chorus
  disambiguation; anchors restricting AutoSync's search range.
- **Real-data replay:** the "Gee" report plus synthetic anchors. With an anchor at the real
  first line, no early wrong guess.
- **Spike page:** the speed and match numbers above.
- **Manual in Chrome:** "Gee" (intro skit, ad-lib) plus one more video with an edit.

## Left to the builder

- Exact similarity thresholds (within the tests).
- The voiced-chunk rule details.
- Worker scheduling and back-pressure.
- Panel wording for the transcription status.
