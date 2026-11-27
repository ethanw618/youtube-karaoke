# More Lyric Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add NetEase Cloud Music as a second lyrics source (with per-character timing), the video's own lyric captions as exact timing (or as the lyrics when nothing else has the song), and show Chinese lyrics in Traditional (HK) characters.

**Architecture:**
- **Service worker:** builds the lyric lines for the content script. It queries LRCLIB and NetEase, picks by the design's rule, converts Simplified to Traditional, and transfers NetEase timing onto LRCLIB text. It returns `lines` instead of raw LRC.
- **Content script:** reads the video's caption cues through a main-world page script after the first lookup. It then either times the chosen lyrics from them (a timing path separate from AutoSync), or uses them as the lyrics when the pick was missing or "may not match".

**Tech Stack:** plain ES modules (MV3), OpenCC dictionaries (Apache-2.0, vendored as generated JS), Node `node:test`.

**Spec:** `docs/specs/2026-11-25-lyric-sources-design.md`

## Global Constraints

- **Lookup order:** LRCLIB first; NetEase fills gaps (spec "Automatic pick", steps 1–8).
- **Source-qualified ids:** `lrclib:<id>`, `netease:<id>`. A saved numeric `lyricsId` without `auto` is a legacy LRCLIB auto pick, re-picked once.
- **Privacy:** only the cleaned song title/artist go to NetEase. Requests use `credentials: 'omit'`.
- **Endpoints:**
  - `https://music.163.com/api/search/get?s=<q>&type=1&limit=10`
  - `https://music.163.com/api/song/lyric?id=<id>&lv=1&yv=1&tv=-1`
- **NetEase failures** of any kind → LRCLIB-only, silently, no retry loop. Timeout 6 s per request.
- **Traditional Chinese:**
  - Chinese text is shown in Traditional with HK forms (OpenCC `s2hk`: STPhrases + STCharacters, then HKVariants).
  - Phrase entries whose key and value differ in length are skipped, so word `from`/`to` indexes stay valid.
- **Caption tracks:**
  - Uploaded only (`kind !== 'asr'`).
  - With lyrics: accepted when ≥ 40% of cues (≥ 4 normalized chars) match a lyric line.
  - Without lyrics: most cues 1–10 s long and containing letters, not only bracketed tags.
- **NetEase credit lines:** `^[^:：]{1,10}\s*[:：]` within the first 20 s are dropped; JSON lines (`{…}`) are skipped.
- **Commits:** one per task, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Distribution:** personal use only; never published as-is (NetEase is unofficial, as with the Demucs weights).

## Review Focus

1. **NetEase changes its response shape or blocks requests** (HTML, 403, `{code: -460}`). Lyrics must still come from LRCLIB with no error shown. Pinned by `netease failure falls back to LRCLIB` (Task 4).
2. **A cover or live version on NetEase with a similar duration.** It must not beat an in-window LRCLIB result without word timing unless NetEase adds `yrc`. Pinned by `NetEase lines-only never replaces an in-window LRCLIB pick` (Task 4).
3. **A mixed Traditional/Simplified or non-Chinese song** (K-pop with Hanja, Japanese kanji). It must not be "converted". Pinned by `looksSimplified is false for Traditional, Japanese and Korean text` (Task 2).
4. **Captions that are a translation** (the "Gee" MV's English track). They must never time or replace the lyrics. Pinned by `an English translation track is rejected for Korean lyrics` (Task 5).
5. **Seeking backwards across an edit when timed by captions.** The shift must follow the video position, not the last cue seen. Pinned by `shiftAt is a pure function of video time` (Task 5).

---

### Task 1: Captions spike (checkpoint)

**Files:** Create `dev/captions-spike.md` (findings only; no product code).

- [ ] **Step 1:** In the built-in browser, open `https://www.youtube.com/watch?v=U7mPqycQ0tQ`. With `javascript_tool` (which runs in the page's main world), find out:
  - (a) `document.getElementById('movie_player').getOption('captions', 'tracklist')` (after `loadModule('captions')` if needed): lists `ko` and `en` with their kinds;
  - (b) whether selecting the `ko` track while `.ytp-caption-window-container` is hidden by an injected style triggers a `/api/timedtext` request whose body (json3) can be captured by wrapping `window.fetch` and `XMLHttpRequest`;
  - (c) whether the cues are the Korean lyrics, compared with LRCLIB track 29575725;
  - (d) how to restore the user's own caption state afterwards.
- [ ] **Step 2:** Write `dev/captions-spike.md`: the working sequence of calls, the response format, sample cues (first 5, times only plus whether they match), and pass/fail.
  - **Pass** = cues captured without showing captions.
  - **If it fails, stop here:** tell the owner, and skip Tasks 5–6. NetEase (Tasks 2–4) still ships.
- [ ] **Step 3: Commit** `docs: captions spike findings`.

### Task 2: Traditional (HK) Chinese conversion

**Files:**
- Create: `scripts/gen-opencc.mjs`, `src/lyrics/hanzi-s2hk.js` (generated).
- Modify: `src/lyrics/hanzi-fold.js` (now also generated by the script; same exported API).
- Test: `test/hanzi.test.js`.

**Interfaces:**
- Produces:
  - `toTraditionalHK(s: string) -> string` (same length as input);
  - `looksSimplified(text: string) -> boolean`;
  - `foldHanzi` unchanged.

- [ ] **Step 1:** Download OpenCC's `STPhrases.txt`, `STCharacters.txt`, `HKVariants.txt`, `TSCharacters.txt` from `https://raw.githubusercontent.com/BYVoid/OpenCC/master/data/dictionary/` into a new scratch directory (data only).
  - `scripts/gen-opencc.mjs <dir>` writes both modules.
  - Same header style as today's `hanzi-fold.js`: source, license `vendor/opencc-LICENSE`, counts.
  - Pairs are stored by code point, not UTF-16 index.
  - Phrases are emitted only when the key and first value have equal length.
- [ ] **Step 2: Failing tests** in `test/hanzi.test.js`:
  - `s2hk converts phrases and characters`: `头发`→`頭髮`, `以后`→`以後`, `里面`→`裡面`, `这件风褛给你`→`這件風褸給你`.
  - `s2hk keeps length and leaves Traditional, Cantonese-only, Latin and Hangul alone`: `嘅咗唔`, `hello`, `사랑`, `說過`.
  - `looksSimplified is false for Traditional, Japanese and Korean text` (`說過的話你還記得嗎`, `君の名は`, `너무 부끄러워`) and true for `说过的话你还记得吗`.
  - `foldHanzi` tests in `test/match.test.js` still pass.
- [ ] **Step 3:** Run `npm test` → the new tests FAIL.
- [ ] **Step 4:** Generate the modules and implement.
  - `toTraditionalHK`: longest-match phrases (max key length from the table), else characters, then HK variants per character.
  - `looksSimplified`: true when at least 3 characters change under `toTraditionalHK` and more change under it than under `foldHanzi`.
  - Load the tables lazily, as `foldHanzi` does.
- [ ] **Step 5:** `npm test` → all PASS.
- [ ] **Step 6: Commit** `feat: Simplified to Traditional (HK) conversion from OpenCC`.

### Task 3: NetEase client and lyric parsing

**Files:**
- Create: `src/lyrics/netease.js`, `test/fixtures/netease/` (the saved real responses: `lyric-65766.json`, `lyric-26082036.json`, `search-fsx.json`).
- Test: `test/netease.test.js`.

**Interfaces:**
- Produces:
  - `searchNetease(query, fetchFn = fetch) -> Promise<Array<{ id: string /* 'netease:<n>' */, trackName, artistName, duration /* s */, source: 'netease' }>>`;
  - `getNeteaseLyrics(numericId, fetchFn = fetch) -> Promise<{ lrc: string|null, yrc: string|null }>`;
  - `linesFromNetease({ lrc, yrc }) -> Line[]`. This is the `buildLines` shape, with `words` (`{ start, end, from, to }`, s and UTF-16 indexes) when `yrc` is present; otherwise from `lrc`; `[]` when neither is present.
- Both fetchers: `credentials: 'omit'`, 6 s `AbortSignal.timeout`, throw on non-OK or `code !== 200`.

- [ ] **Step 1: Failing tests:**
  - `search results are normalized` (fixture `search-fsx.json` → first `{ id: 'netease:65766', trackName: '富士山下', duration: 258.902 }`);
  - `yrc gives per-character words` (65766: the first lyric line starts at 22.18 s. Its first word is `{ start: 22.18, end: 22.47, from: 0, to: 1 }`; every word's `text.slice(from, to)` is non-space);
  - `credit lines and JSON lines are dropped` (no line text contains `作词`/`作曲`/`编曲`/`制作人`);
  - `lrc only when yrc is missing` (26082036 → lines without `words`, the first real lyric present);
  - `neither → []`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement.
  - yrc line regex: `^\[(\d+),(\d+)\](.*)$`; word regex: `\((\d+),(\d+),\d+\)([^(]*)`.
  - Line text = concatenated word texts with trailing spaces trimmed. Whitespace-only words get no entry.
  - Build lines via `buildLines` with `src` passthrough, as in `lyricsfile.js`.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: NetEase lyrics client (LRC and per-character yrc)`.

### Task 4: Picking across sources

**Files:**
- Create: `src/lyrics/sources.js`.
- Modify:
  - `src/lyrics/pick.js`: extract `rankByDuration`; `pickResult` keeps its behaviour and its tests.
  - `src/background/service-worker.js`: `LYRICS_AUTO`, `LYRICS_SEARCH`, `LYRICS_CHOOSE`.
  - `src/shared/messages.js`.
  - `manifest.json`: add `https://music.163.com/*` to host permissions.
- Test: `test/sources.test.js`.

**Interfaces:**
- Consumes: Task 2 `toTraditionalHK`, `looksSimplified`, `foldHanzi`; Task 3 functions; existing `searchLrclib`, `getLrclib`, `linesFromLyricsfile`, `parseLrc`, `buildLines`, `cleanTitle`.
- Produces:
  - `rankByDuration(results, videoDuration) -> { inWindow: Array<{ r, extra }>, closest: r|null }`.
  - `pickLyrics({ title, duration }, deps = { searchLrclib, searchNetease, getNeteaseLyrics }) -> Promise<{ lines, source, ids, track, mayNotMatch }>`:
    - `source`: `'lrclib' | 'netease' | 'lrclib+netease' | null`;
    - `ids`: `{ lyricsId: 'lrclib:<n>'|'netease:<n>', timingId?: 'netease:<n>' }`.
  - `loadSaved(saved, deps) -> Promise<same>` for a saved `lyricsId`/`timingId`.
  - `transferTiming(textLines, timedLines) -> Line[] | null`: NetEase lines with LRCLIB text where the folded texts agree. Returns null unless ≥ 70% of lines agree.
  - `toLinesFromLrclib(track) -> Line[]`: moved from `main.js` `toLines`.
  - All `lines` returned are final: Simplified Chinese has been converted when `looksSimplified`.
  - **Messages:**
    - `LYRICS_AUTO`/`LYRICS_CHOOSE` responses: `{ lines, source, track, mayNotMatch, offset, autoOffset }`, no longer `lrc`/`lyricsfile`.
    - `LYRICS_SEARCH` results gain `source` and string ids.

- [ ] **Step 1: Failing tests** (injected fake fetchers):
  - `LRCLIB in-window with word timing wins`
  - `NetEase yrc adds timing to LRCLIB text when they agree` (`source: 'lrclib+netease'`, Traditional text, `words` present)
  - `NetEase yrc used alone when the texts disagree`
  - `NetEase lines-only never replaces an in-window LRCLIB pick`
  - `only NetEase in window → NetEase, converted to Traditional`
  - `neither in window → closest, mayNotMatch`
  - `netease failure falls back to LRCLIB` (search throws; lyric returns HTML)
  - `NetEase candidates: first of the top 3 in-window with lyrics`
  - `loadSaved reads lrclib:, netease:, timingId and legacy numeric ids`
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement `sources.js`, then wire the service worker:
  - **Storage:** a pick saves `{ lyricsId, timingId, auto: true, mayNotMatch }`; `LYRICS_CHOOSE` saves `auto: false`.
  - **Legacy:** a numeric `lyricsId` without `auto` is re-picked once. If the new `ids` differ from `lrclib:<old>`, drop `autoOffset`, `offset`, `offsetBase`.
  - **Unfetchable `netease:` saved choice:** fresh `pickLyrics` for this playback, storage untouched.
  - **`main.js`:** `toLines` is replaced by using `res.lines`. `st.lyricsSource` becomes `res.source`.
  - **Panel:** search results show "LRCLIB"/"NetEase".
- [ ] **Step 4:** `npm test` → PASS. Also `node --check` on the touched files and `node scripts/check-manifest.mjs`.
- [ ] **Step 5: Commit** `feat: NetEase as a second lyrics source with timing transfer`.

### Task 5: Caption logic (pure)

**Files:** Create `src/lyrics/captions.js`. Test `test/captions.test.js`.

**Interfaces:**
- Consumes: `matchTranscript`, `normalizeText` (`match.js`), `buildLines`.
- Produces:
  - `chooseTrack(tracks, lines|null, title) -> track|null`
    - `tracks`: `[{ languageCode, kind, name }]`;
    - only uploaded tracks;
    - language from `languageHint(lines)`, or from the title's script: `korean→ko`, `japanese→ja`, `chinese→zh*|yue`, `english→en`.
  - `captionAnchors(cues, lines) -> Array<{ t, d }>`:
    - `cues`: `[{ start, end, text }]` in video time;
    - pass 1 keeps unique matches; pass 2 resolves repeats with `hintD` = d of the nearest pass-1 anchor in time;
    - an anchor whose d differs by > 1 s from both neighbours is dropped.
  - `acceptsCaptions(cues, lines) -> boolean`: ≥ 40% of eligible cues anchored.
  - `looksLikeLyricCues(cues) -> boolean`: rule in Global Constraints.
  - `shiftAt(anchors, t) -> number|null`: d of the latest anchor with `anchor.t ≤ t + 0.5`, else the first; null if there are no anchors.
  - `linesFromCues(cues) -> Line[]`.

- [ ] **Step 1: Failing tests:**
  - `Korean lyric captions anchor at the true shift` (synthetic cues from the Gee lines shifted by 21.0, lightly garbled → every anchor d within 0.05 of 21.0)
  - `an English translation track is rejected for Korean lyrics`
  - `chorus repeats resolve to the right occurrence`
  - `an edit mid-video: shiftAt follows it` (d 21 before 120 s, 24 after)
  - `shiftAt is a pure function of video time` (query 150, then 30, then 150: same answers as fresh)
  - `one outlier anchor is ignored`
  - `[Music]-only and auto-generated tracks are never chosen`
  - `cues become lines`
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: lyric caption matching and timing`.

### Task 6: Reading captions in the page, and the caption timing path

**Files:**
- Create: `src/content/captions-page.js` (main world, `document_start`, top frame only).
- Modify:
  - `manifest.json` (a second content script entry with `"world": "MAIN"`);
  - `src/content/main.js`;
  - `src/content/panel.js`;
  - `src/content/sync-report.js`.

**Interfaces:**
- Consumes: Task 1's working sequence, Task 5 functions.
- **Page script ↔ content script** (window `postMessage`; both sides check `event.source === window` and `data.kk === 'captions'`):
  - request `{ kk: 'captions', op: 'tracks', reqId }` → `{ kk: 'captions', reqId, tracks }`;
  - request `{ kk: 'captions', op: 'cues', reqId, languageCode }` → `{ kk: 'captions', reqId, cues | error }`.
- **Content behaviour after `LYRICS_AUTO`:**
  1. Ask for tracks (2 s timeout), then `chooseTrack`, then cues (8 s timeout).
  2. **In-window lyrics and `acceptsCaptions`:** `st.captionAnchors` = anchors.
     - `lyricTime` uses `shiftAt(anchors, video.currentTime)` as the auto shift while the auto-sync toggle is on, in Classic and AI mode alike.
     - AutoSync is not created and transcription is off (`AUDIO_CONTROL transcribe false`).
     - The manual offset's base is the current caption shift.
  3. **`mayNotMatch` or no lyrics:**
     - if `acceptsCaptions` → treat as in-window (step 2);
     - else if `looksLikeLyricCues` → lines = `linesFromCues(cues)`, auto shift 0, source `'captions'`.
  4. Any failure or timeout → today's behaviour.
- **Panel:**
  - track line names the source: "LRCLIB", "NetEase · per-character timing", "LRCLIB text · NetEase timing", "Video captions";
  - auto-sync line: "timed by the video's captions".
- **Report:** `captionAnchors: [[t, d], …]` (r1, r2).

- [ ] **Step 1:** Implement the page script from `dev/captions-spike.md`. Restore the user's caption state afterwards.
- [ ] **Step 2:** Wire `main.js`, the panel and the report.
- [ ] **Step 3:** `node --check` on the touched files, `npm test`, `node scripts/check-manifest.mjs`.
- [ ] **Step 4: Manual check** in the built-in browser with the page script injected by hand (`javascript_tool`): the tracks and cues messages answer for the Gee MV. Then the owner checks in Chrome:
  - **"Gee":** "timed by the video's captions", lyrics on time.
  - **富士山下:** NetEase per-character sweep, Traditional text.
- [ ] **Step 5: Commit** `feat: video captions time the lyrics (or are the lyrics)`.
