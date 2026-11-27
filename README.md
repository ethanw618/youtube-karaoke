# YouTube Karaoke (Chrome extension prototype)

Turns a YouTube music video into karaoke: the singer's voice is removed from the tab's audio, your
microphone plays through the speakers with reverb, and Hong Kong KTV-style lyrics are drawn over
the video (two alternating lines with a blue sweep). Lyrics come from [LRCLIB](https://lrclib.net).
When LRCLIB has word timing for a song, the sweep follows each word (for Chinese songs, usually each
phrase); the panel then shows "(word timing)" after the song name. Otherwise it sweeps evenly across each line.

## Install

[![Download for Chrome](https://img.shields.io/badge/Download-for%20Chrome-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/ethanw618/youtube-karaoke/releases/latest/download/youtube-karaoke.zip)

1. Click **Download for Chrome** above and unzip the file. You get a `youtube-karaoke` folder.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and pick
   that folder.
3. A setup page opens. Click **Allow microphone** and check that the level bar moves.
4. Open a YouTube music video and click the extension's toolbar icon. The badge shows **ON**.
   Click it again to turn karaoke off.

Chrome installs extensions in one click only from the Chrome Web Store, so this takes the few steps
above. Keep the folder where it is: Chrome loads the extension from it. To update, download the new
zip, replace the folder's contents, and click the reload arrow on the extension's card in
`chrome://extensions`. (From a clone of this repository, pick the repository folder instead.)

The **Karaoke** button in the top-right of the video opens the controls: vocal removal amount, mic
on/off and volume, reverb, lyrics timing (±0.5 s), a band to hide lyrics printed in the video, and
a lyrics search if the automatic match is wrong.

Use wired headphones or speakers: Bluetooth adds a noticeable delay to your voice. Keep the mic
away from the speakers to avoid howling.

## Song queue

- Every YouTube video page has a **+ Karaoke queue** button under the title. It adds the video to
  the end of the queue, and clicking it again takes it out. **⏭ Play next** beside it puts the
  video first instead. It works in any YouTube tab, so you can pick the
  next songs in another tab while you sing in the karaoke tab.
- Each video in the sidebar has a **+ Karaoke queue** button in its thumbnail's corner. Click it
  to queue that video without leaving the page. Queued videos show **✓ In karaoke queue**, and
  clicking it takes them out. Playlists and mixes (a stack of thumbnails) have no button.
- The Karaoke panel lists the queue under **Up next**. Use ⏭ to play a song next, ↑ ↓ to reorder
  and ✕ to remove a song. **Next song ▶** skips to the next song now.
- **Random order** in the panel picks the next song at random from the queue each time a song
  starts, so it can still be got ready while the current one plays.
- When a song ends, the next one starts by itself. In AI mode it starts without the countdown: in
  the current song's last seconds (as many as the AI looks ahead) its invisible copy has already
  finished, so the next song's start goes through the AI then.
- Getting songs ready ahead: once a song has played 10 s, the next song's video loads hidden and
  muted and sits through its ad, and the lyrics of the first 10 queued songs are looked up.
- In AI mode the next song's start is also separated ahead: its hidden copy plays its first
  seconds muted (as its own audio stream: none of it is heard), and the AI separates that between
  the current song's chunks. Then **Next song ▶** mid-song starts it at once, with no countdown:
  the panel says "it starts at once, whenever you skip to it". This takes about half a minute
  after the next song loads; skipping before then still shows the countdown.
- The queue is kept in the extension's storage until you empty it.

### Phones (QR code)

People in the room can add songs from their phones, with nothing going through the internet:

1. Once: set it up. In this folder, open `party` and double-click **Install phone queue.command**
   (macOS), or run `npm run party:install` (macOS, Linux, Windows). It needs Node 18 or newer, and
   lets Chrome start the phone queue's small server on this computer. Run it again if you move
   this folder or Node.
2. In the Karaoke panel, press **📱 Start phone queue**. The panel shows a QR code, and **Show QR
   on the video** puts it big on the screen for the room. **Stop phone queue** (or closing Chrome)
   stops it. (`npm run party` runs the same server in a terminal instead.)
3. On a phone on the same Wi-Fi, scan it and type a name. Then search for a song and tap **Add**,
   or paste a YouTube link (in the YouTube app: Share → Copy link). The song goes into the queue
   within a couple of seconds.

- Phones' songs take turns: everyone's first song before anyone's second. Songs queued on the
  karaoke screen itself count as one more singer, and you can still reorder anything in the panel.
- Phones have the karaoke screen's controls too: pause or play, skip to the next song, ⏭ play a
  song next, ↑ ↓ reorder, ✕ remove, and Random order. Anyone with the room's QR code can use them.
- The QR code holds the room's secret. It stays the same for 12 hours, so phones stay in when
  the server restarts (`npm run party -- --new-room` starts a new one). Without it a phone can't
  see or add anything, and only this computer's karaoke tab can collect the requests.
- The server sends phones' searches to YouTube (reading its results page, no API key) and looks
  up pasted videos' titles with YouTube's oEmbed. Phones load the results' thumbnails from YouTube.
  Nothing else leaves your network.

## AI mode (default)

- Vocals are removed by an AI model (HT-Demucs, vocals) running on your Mac's graphics chip. The
  first time, it downloads once (~87 MB, from Hugging Face) while the classic remover plays; the
  panel shows the progress. Later starts take a few seconds.
- The AI needs about 10 s of audio ahead of what you hear, so an invisible copy of the video plays
  ~10 s ahead and feeds it. At the start and after you seek, the video waits behind a short
  countdown ("Getting the backing track ready… N"); pausing and resuming are instant.
- **Auto-sync** shifts the lyrics to match when singing is actually heard; the panel shows
  "listening…" then "locked +N s". The ±0.5 s buttons fine-tune on top. A locked shift is saved
  per video.
- If AI can't run (no WebGPU, download failed, too slow, or the video can't play embedded), it
  falls back to Classic and says why in the panel. You can also pick Classic there.
- The model's weights are for personal/research use only (their license is unclear), so don't
  publish this extension with them.

## Notes

- Duets: a bracketed part sung at the same time as the line shows as a line of its own and lights
  up as it's sung. With **Duet singers (experimental)** on in the panel (off by default), each
  singer's lines are also coloured and labelled where the singer changes: 男 / 女 / 合 for Chinese,
  Japanese or Korean lyrics, M / F / Both for others. Lyrics that mark their singers ("男：") are
  labelled from the marks; other duets are told apart by voice as they're heard, which isn't
  reliable yet.
- Vocal removal is the classic center-cancel method: it works on stereo mixes with a centered
  vocal, keeps the bass, and leaves some vocal echo. Mono videos show a warning.
- The vocal remover is swappable (`src/audio/engines/registry.js`). To try the buffered test
  engine (1 s delay, proves an AI engine can slot in), run this in the extension's service-worker
  console: `chrome.storage.local.set({ devEngine: 'classic-buffered-test' })`.
  Remove it with `chrome.storage.local.remove('devEngine')`.

## Develop

- `npm test` runs the unit tests (Node 25, no dependencies).
- `node scripts/check-manifest.mjs` checks that every file the manifest names exists.
- `dev/ai-demo.html` runs the AI on a test mix (`dev/make-test-voice.sh` first) and reports speed and separation; it can also separate a song file you pick.
- `dev/overlay-demo.html` drives the lyric overlay with a fake clock: serve the folder
  (`python3 -m http.server 8737`) and open `http://127.0.0.1:8737/dev/overlay-demo.html`
  (add `?t=13` to freeze at a time, `?words` for the word-timed sample).
- Design: `docs/specs/`. Build plan: `docs/superpowers/plans/`.
- Release: push a version tag (`git tag v0.2.0 && git push origin v0.2.0`). GitHub Actions runs the
  tests and attaches `youtube-karaoke.zip` (built by `scripts/package.sh`) to the release; the
  download button always gets the newest one.

## License

MIT (see [LICENSE](LICENSE)). The bundled third-party code keeps its own licenses: ONNX Runtime
Web and demucs-web (MIT), Transformers.js and OpenCC data (Apache-2.0), in `vendor/`. The AI models
aren't in this repository: the extension downloads them on first use, under their own terms.
