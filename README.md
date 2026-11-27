# YouTube Karaoke (Chrome extension prototype)

Turns a YouTube music video into karaoke:

- **The singer's voice is removed** from the video's sound, by an AI running on your computer.
- **Your microphone plays through the speakers**, with reverb.
- **Hong Kong KTV-style lyrics** are drawn over the video: two alternating lines with a blue sweep
  that follows each word when the lyrics have word timing. Lyrics come from
  [LRCLIB](https://lrclib.net), and line up with the singing by themselves.
- **A song queue** you fill from any YouTube page, or from **phones in the room** by scanning a QR
  code. The next song is got ready while the current one plays, so there's no wait between songs.

All audio stays on your computer.

## Install

[![Download for Chrome](https://img.shields.io/badge/Download-for%20Chrome-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/ethanw618/youtube-karaoke/releases/latest/download/youtube-karaoke.zip)

1. Click **Download for Chrome** above and unzip it. You get a `youtube-karaoke` folder. Keep it
   where it is: Chrome loads the extension from it.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and
   pick that folder.
3. A setup page opens. Click **Allow microphone** and check that the level bar moves.
4. Open a YouTube music video and click the extension's toolbar icon. The badge shows **ON**. Click
   it again to turn karaoke off.

Chrome installs extensions in one click only from the Chrome Web Store, so this takes the steps
above. To update: download the new zip, replace the folder's contents, and click the reload arrow
on the extension's card in `chrome://extensions`. (From a clone of this repository, load the
repository folder instead.)

Use wired headphones or speakers: Bluetooth adds a noticeable delay to your voice. Keep the mic
away from the speakers to avoid howling.

## Singing

The **Karaoke** button in the top-right of the video opens the panel:

- **Vocal remover**: AI (default) or Classic, and how much of the singer's voice to keep.
- **Microphone**: on/off, volume and reverb.
- **Lyrics**: auto-sync, AI word timing, ±0.5 s fine-tuning (saved per video), a band to hide
  lyrics printed in the video, and a lyrics search if the automatic match is wrong. With no lyrics
  found, it can transcribe the singing instead.
- **Duet singers (experimental)**, off by default: colours and labels each singer's lines (男 / 女 /
  合 for Chinese, Japanese or Korean lyrics, M / F / Both for others). With it off, a bracketed part
  sung at the same time as the line still shows as a line of its own and lights up as it's sung.

### AI mode (default)

- Vocals are removed by an AI model (HT-Demucs, vocals) on your computer's graphics chip. The first
  time it downloads once (~87 MB, from Hugging Face) while the Classic remover plays; later starts
  take a few seconds.
- The AI needs about 10–16 s of sound ahead of what you hear, so an invisible copy of the video
  plays that far ahead and feeds it. At the start and after you seek, the video waits behind a short
  countdown ("Getting the backing track ready… N"); pausing and resuming are instant.
- **Auto-sync** shifts the lyrics to where the singing is heard: the panel shows "listening…" then
  "locked +N s". A locked shift is saved per video.
- If the AI can't run (no WebGPU, download failed, too slow, or the video can't play embedded), it
  falls back to Classic and says why. Classic is center-cancel: it works on stereo mixes with a
  centered vocal, keeps the bass, and leaves some vocal echo.
- The model's weights are for personal/research use only (their license is unclear), so don't
  publish this extension with them.

## Song queue

- **Adding songs**:
  - **+ Karaoke queue** under the title of any video page adds it to the end of the queue;
    **⏭ Play next** puts it first.
  - Each sidebar video has **+ Karaoke queue** in its thumbnail's corner, which queues it without
    leaving the page (playlists and mixes don't).
  - Any YouTube tab works, so you can pick songs in another tab while you sing.
- **The panel's Up next**: ⏭ play next, ↑ ↓ reorder, ✕ remove, **Next song ▶** to skip, and
  **Random order**.
- **Between songs**: when a song ends, the next one starts by itself. In AI mode there's no
  countdown, because the next song's start already went through the AI as the last one ended.
- **Skipping mid-song**: once a song has played 10 s, the next song loads hidden and muted (its ad
  plays out silently) and its lyrics are looked up. About half a minute later its start has been
  separated too, and the panel says "it starts at once, whenever you skip to it". Skipping before
  then shows the countdown.
- The queue is kept until you empty it.

### Phones (QR code)

People in the room can add songs and use the controls from their phones, over your Wi-Fi.

**With the relay** (`RELAY_URL` set in `src/shared/relay-config.js`; [relay/README.md](relay/README.md)
deploys it), there's nothing to install: press **📱 Start phone queue** in the Karaoke panel and
phones scan the QR code. The relay only introduces each phone to this computer; then they talk
directly over the Wi-Fi, and the room's secret never reaches it.

**Without it**, phones use a small server on this computer instead:

1. **Once**: in the `youtube-karaoke` folder, open `party` and double-click
   **Install phone queue.command** (macOS; if it says it's from an unidentified developer,
   right-click it and choose **Open**). On Linux or Windows, run `npm run party:install` in the
   folder. It needs [Node.js](https://nodejs.org) 18 or newer, and lets Chrome start the phone
   queue's small server on this computer. Run it again if you move the folder or reinstall Node.
2. In the Karaoke panel, press **📱 Start phone queue**. It shows a QR code, and **Show QR on the
   video** puts it big on the screen. It stops with **Stop phone queue**, when karaoke is turned
   off, or when Chrome closes. The first time, macOS may ask whether Node can accept incoming
   connections: allow it.
3. **On a phone** on the same Wi-Fi, scan the code and type a name. Search for a song and tap
   **Add**, or paste a YouTube link (in the YouTube app: Share → Copy link).

- **Taking turns**: phones' songs take turns, everyone's first song before anyone's second. Songs
  queued on the karaoke screen count as one more singer, and the screen can still reorder anything.
- **Controls**: phones get pause or play, skip, play next, reorder, remove and Random order. Anyone
  with the room's QR code can use them.
- **The room's secret**: it's in the QR code, and lasts 12 hours, so phones stay in when the server
  restarts. Without it a phone can't see or add anything, and only this computer's karaoke tab
  collects the requests.
- **What leaves your network**: the server sends phones' searches to YouTube and looks up pasted
  videos' titles there; phones load thumbnails from YouTube. Nothing else does.
- **From a terminal instead**: `npm run party` runs the same server
  (`npm run party -- --new-room` for a new QR code).

## Develop

- `npm test` runs the unit tests (Node 22 or newer, no dependencies).
- `node scripts/check-manifest.mjs` checks that every file the manifest names exists.
- Dev pages (serve the folder with `python3 -m http.server 8737`):
  - `dev/overlay-demo.html` drives the lyric overlay and panel with a fake clock. Add `?t=13` to
    freeze at a time, `?words` for word timing, `?queue`, `?party`, `?en` for an English duet.
  - `dev/ai-demo.html` runs the AI on a test mix (`dev/make-test-voice.sh` first).
  - `dev/qr-check.html` checks the QR encoder against the browser's own QR reader.
  - `node dev/relay-standin.mjs` runs the phone queue's relay locally; open
    `http://localhost:8789/dev/party-relay-check.html` to host a room with it.
- The vocal remover is swappable (`src/audio/engines/registry.js`). To try the buffered test engine,
  run `chrome.storage.local.set({ devEngine: 'classic-buffered-test' })` in the extension's
  service-worker console, and `chrome.storage.local.remove('devEngine')` to undo it.
- Design: `docs/specs/`. Build plan: `docs/superpowers/plans/`.
- Release: push a version tag (`git tag v0.4.0 && git push origin v0.4.0`). GitHub Actions runs the
  tests and attaches `youtube-karaoke.zip` (built by `scripts/package.sh`) to the release; the
  download button always gets the newest one.

## License

MIT (see [LICENSE](LICENSE)). The bundled third-party code keeps its own licenses: ONNX Runtime Web
and demucs-web (MIT), Transformers.js and OpenCC data (Apache-2.0), in `vendor/`. The AI models
aren't in this repository: the extension downloads them on first use, under their own terms.
