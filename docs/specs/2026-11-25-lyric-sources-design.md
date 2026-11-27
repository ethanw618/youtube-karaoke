# More Lyric Sources — Design (v4)

Date: 2026-11-25
Status: approved by the owner 2026-11-25 ("lets do it"); builder-check answers folded in
Builds on: `docs/specs/2026-11-25-transcription-sync-design.md` (v3)

## Intent

LRCLIB is the only lyrics source today, and it is thin for the songs the owner sings
(Cantopop, Mandarin and K-pop). It rarely has word-by-word timing, so most songs sweep evenly
across each line. The owner asked for more sources and chose both of the following:

1. **NetEase Cloud Music**: a large catalogue of Chinese, Cantonese and Korean songs, often with
   per-character timing ("yrc").
2. **The video's own captions**: some official music videos carry uploaded lyric captions,
   timed to that exact video.

The owner is in Hong Kong: Chinese lyrics are shown in Traditional characters with Hong Kong
forms.

## Goals

1. Find lyrics for more songs: LRCLIB first, then NetEase.
2. Word-by-word sweep wherever any source has word timing.
3. When the video has lyric captions, use them to time the lyrics to the video exactly. Use them
   as the lyrics themselves when no other source has the song.
4. Show Chinese lyrics in Traditional (Hong Kong) characters, whatever the source.
5. Manual search lists results from both sources, labelled by source.

## Non-goals

- Musixmatch, Spotify, Apple Music, QQ Music, Kugou. Each needs an account, a paid key or
  decryption.
- Translated or romanized lyrics.
- Fixing the "Gee" drift. That waits for the owner's new sync report with the timeline.

## Anti-goals

- A wrong song's lyrics picked because a new source matched loosely. The same duration rules as
  LRCLIB apply.
- Captions that are a translation, a description ("[Music]") or YouTube's auto-generated speech
  recognition being treated as lyrics.
- Sending anything but the song title and artist to NetEase (same as LRCLIB).
- A NetEase outage or API change breaking lyrics that LRCLIB still has.

## Constraints

- **NetEase is unofficial.** It has no public API. The web endpoints work without an account
  (checked 2026-11-25):
  - `music.163.com/api/search/get?s=…&type=1`
  - `music.163.com/api/song/lyric?id=…&lv=1&yv=1`
  The owner accepted that these may change or break. They're grey under NetEase's terms; this is
  personal use and must never ship publicly as-is (same rule as the Demucs weights).
- **NetEase text is Simplified for Chinese songs.**
- **Captions can't be fetched directly.** YouTube's caption URL returns an empty body to plain
  requests (checked 2026-11-25: the "Gee" MV lists `en` and `ko` tracks, but the URL returned 0
  bytes). The player itself can load them. The extension must get them from the page's own
  player (a script in the page's main world), not with its own request.
- MV3: no remote code. New hosts in `host_permissions`. Data tables are vendored.

## Approaches

The owner picked "both" (NetEase, then the video's captions) from:

1. **NetEase as a second source** — large coverage of Asian songs, and per-character timing for
   many Chinese and Cantopop songs. Unofficial; text is Simplified.
2. **The video's own captions** — exact timing to the video when the uploader added lyric
   captions. Line timing only, the coverage is unknown, and it has to be read from the player.
3. Musixmatch, Spotify, Apple Music, QQ Music — the biggest catalogues, with word timing, but
   each needs an account, a paid key or decryption. Rejected.

How captions are used (builder's proposal, the owner can correct it):

- **(a) Captions are the timing reference.** Each caption line is matched to the chosen lyrics
  by text. Every match gives the exact shift for that part of the video, and auto-sync locks
  from those instead of from loudness. Captions replace the lyrics only when no other source has
  the song. **Chosen**: it keeps word timing from LRCLIB/NetEase and still fixes sync exactly.
- (b) Captions replace the lyrics whenever they exist. Simpler, but this loses word-by-word
  timing on songs that have it.

## Design

### Sources and picking

- **Source-qualified ids:** `lrclib:<id>`, `netease:<id>`, `captions:<videoId>:<lang>`. Saved
  choices without a prefix are LRCLIB (existing data).
- **Automatic pick for a video** (builder's call). LRCLIB stays first, and NetEase fills gaps:
  1. Query LRCLIB and NetEase in parallel, with the same cleaned title as today and the same
     fallback to the track name alone. NetEase durations are in ms and are converted.
  2. Run each source's results through the existing duration rule (`pick.js`) on its own.
  3. **LRCLIB has an in-window result with word timing:** use it.
  4. **LRCLIB has an in-window result without word timing, and NetEase has an in-window `yrc`
     result:**
     - use LRCLIB's text with NetEase's timing transferred (see Traditional Chinese) when the
       folded texts agree on most lines;
     - otherwise use NetEase's result.
  5. **LRCLIB has an in-window result, and NetEase has nothing better:** use LRCLIB.
  6. **Only NetEase has an in-window result:** use it.
  7. **Neither has one:** captions come next (see Video captions). After that, the closest
     result flagged "may not match", as today.
  8. The automatic pick is saved with `auto: true`. A manual choice from search is saved with
     `auto: false` and is never re-picked.
- **Videos picked before this version** (builder's call). Their saved `lyricsId` has no prefix
  and no `auto` flag:
  - Treat it as an automatic LRCLIB pick, re-picked once with the new rules.
  - If the re-pick chooses a different source or song, the saved `autoOffset` and manual
    `offset` are dropped, since they were measured against the old line times.
- **Failure:** if NetEase fails (network, changed format), LRCLIB alone is used, silently.
  Nothing is retried in a loop.
- **A saved `netease:` choice that can't be fetched** falls back to a fresh automatic pick for
  this playback, without overwriting the saved choice.
- **Manual search** lists both sources' results, each labelled "LRCLIB" or "NetEase", with word
  timing marked.

### NetEase lyrics

- **`lrc` field:** standard LRC.
  - The leading JSON credit lines (`{"t":…,"c":[…]}`) are skipped.
  - Credit-only lines such as "作词 : …" / "作曲 : …" within the first 15 s are dropped, as
    LRCLIB results don't have them.
- **`yrc` field (word timing):**
  - Format: `[lineStartMs,lineDurMs](wordStartMs,wordDurMs,0)word(…)…`.
  - Each word becomes `{ start, end, from, to }` in the existing `line.words` shape, so the
    overlay sweeps it with no overlay changes.
  - JSON credit lines are skipped.
  - When `yrc` is present it's used instead of `lrc`.

### Traditional Chinese

- **When Chinese lyrics arrive in Simplified** (detected by script share, as `languageHint`
  does), they're converted to Traditional with Hong Kong forms. This uses OpenCC's `s2hk`
  conversion:
  - phrases first, then characters, then HK variants;
  - vendored from OpenCC under Apache-2.0, like the existing TSCharacters table.
- **When both sources have the same song** and LRCLIB's text is already Traditional:
  - use LRCLIB's text with NetEase's word timing transferred onto it, character by character;
  - matching goes through `foldHanzi`;
  - only when the folded texts of the line agree.
  - Otherwise use the converted NetEase text.
- Word boundaries (`from`, `to`) are kept: the conversion is one character to one character for
  phrase entries of equal length. Entries that change length are skipped.

### Video captions

- **A main-world page script** (registered in the manifest with `"world": "MAIN"`):
  - lists the player's caption tracks;
  - loads one without showing it on screen;
  - hands its cues to the content script with `window.postMessage`, under a karaoke-specific
    message type checked on receipt.
- **Which tracks count:**
  - uploaded tracks only (not `kind: 'asr'`);
  - in the lyrics' language, or the title's script when there are no lyrics.
  - When lyrics exist, the track must match them: at least 40% of its cues match a lyric line
    by `similarity` (`match.js`).
  - With no lyrics, the track counts if most cues are 1–10 s long and contain letters (not
    "[Music]").
- **Use as timing** (builder's call). This is a separate timing path that doesn't go through
  AutoSync:
  - Each matched cue gives an exact shift `d = cueStart − lineStart`; repeats are resolved like
    transcripts.
  - All cues are known up front, so the shift used at video time t is the one from the nearest
    matched cue before t. This is exact after seeks and follows edits in the video.
  - It works in Classic mode too: Classic is the fallback whenever the hidden copy can't play,
    which is common for label-owned MVs, the ones most likely to have lyric captions.
  - It applies whenever the auto-sync toggle is on. With captions, auto-sync's loudness and
    transcription estimates are not used.
  - The manual fine-tune still applies on top. Its base is the caption shift.
- **Use as lyrics:** when neither source has an in-window result. Captions beat a "may not match"
  result, so they're read before the final pick (step 7 above). Cues become lines; no word
  timing.
- **Spike first (checkpoint):** a dev check on the "Gee" MV must show:
  - the Korean track's cues can be read from the page's player without showing captions;
  - and whether they are the lyrics.
  - If reading fails, captions are dropped from this version and the owner is told. NetEase
    still ships.

### Panel and report

- **Panel:** the track line names the source ("NetEase · per-character timing", "LRCLIB",
  "Video captions"). When captions time the lyrics, the auto-sync line says so ("timed by the
  video's captions").
- **Sync report:** gains `source` with the source id, and the caption anchors.

## Testing

- **Node:**
  - NetEase `lrc` and `yrc` parsing, using real response samples saved as fixtures (credit lines,
    JSON lines, multi-word lines);
  - picking across sources (duration rule, tie to LRCLIB, NetEase failure falls back);
  - legacy saved ids;
  - Simplified→Traditional for common phrases (头发→頭髮, 以后→以後, 里面→裡面);
  - timing transfer onto LRCLIB text;
  - caption-track acceptance (lyrics, translation, "[Music]", auto-generated);
  - caption anchors locking AutoSync.
- **Spike page:** captions read from the Gee MV.
- **Manual in Chrome:**
  - a Cantopop song (富士山下, NetEase per-character timing, shown in Traditional);
  - "Gee" (captions, if the spike passes).

## Left to the builder

- Exact caption-acceptance thresholds (within the tests).
- How the main-world script loads a track without showing it.
- Parallel-query timeouts.
- Panel wording.
