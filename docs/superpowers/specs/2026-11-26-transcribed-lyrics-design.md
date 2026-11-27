# Lyrics from transcription — design

## Intent
When no lyrics are found, or the lyrics found are badly wrong for the video, show what is
actually sung, transcribed on the Mac, so there is still something to sing along to.

## Goals
- No lyrics found (and the AI vocal remover running): transcribed lyrics start on their own.
- Lyrics found but they don't match the singing: the panel offers "Lyrics don't seem to match —
  use transcription" (the user's choice: ask, never switch on its own).
- The panel always lets the user switch to transcription and back.
- Transcribed lines get the same KTV display and, where the timing model can place them,
  syllable sweep.

## Non-goals
- Saving or sharing transcripts; editing them.
- Matching published lyrics quality (Whisper on singing misses and garbles words).

## Anti-goals
- Audio leaving the Mac (Whisper and the timing model run on-device, as today).
- Audio gaps from overloading the GPU.

## Constraints
- Whisper-small (existing transcriber worker) transcribes ~5.85 s chunks of separated vocals;
  one in flight plus one waiting. It is skipped when separation already takes over 60% of each
  chunk's time.
- Lines appear only once their chunk is transcribed: about 5 s ahead of the singing, not a song ahead.
- Without lyrics there is no language hint: Whisper detects the language.

## Approaches
1. **Transcript text, timed by the timing model (chosen).** Each transcribed chunk becomes one
   or more lines placed where the chunk's singing is; the MMS aligner (already running on the
   same vocals) times their syllables inside that stretch, like the second pass does for lyrics.
   Where it can't (weak match, script it can't read), the line sweeps evenly over its singing.
2. Whisper's own word timestamps: needs a different model export and is unreliable on singing.
3. Chunk text swept evenly only: simplest, but no syllable timing.

## The design
- **Mismatch check:** with AI timing on, after 30 s of singing heard with no two timed lines
  agreeing (no agreed shift) and fewer than 2 lines timed, the panel shows the offer. Dismissed
  for that video if the user says no.
- **Transcription mode:** the transcriber runs on every sung chunk; its text is split into lines
  (at sentence punctuation, or ~40 characters), placed over the chunk's sung span (video time),
  then timed by the aligner within that span (±0.5 s). Lines flow through the existing display
  (displayLines → buildSchedule → overlay) in video time.
- **Panel:** source line says "Lyrics: transcribed (may contain mistakes)"; buttons
  "Use transcription" / "Back to lyrics".
- **GPU:** in transcription mode the transcriber has priority over loudness work; if the Mac is
  too busy, the panel says transcription isn't available.

## Left to the builder
- Line splitting details, how a chunk's text is spread when it spans two lines of singing,
  status wording.
