// The next queued song's hidden copy, loaded while the current song plays (shared/queue.js).
// It stays muted, sits through its ad, and waits paused at its start; in the current song's last
// L seconds it plays into the AI pipeline (feed), and the next song's Lookahead then adopts it.
// Its start can also be captured (still muted: the video's own stream, not the tab's sound) to be
// separated ahead of time, so skipping to it mid-song needs no look-ahead wait (cue).

import { hiddenPlayerUrl, isAdShowing, hiddenHost } from './youtube.js';
import { standbyStep } from '../shared/queue.js';
import { playerErrorText } from './lookahead.js';

const TICK_MS = 100; // the mute guard must be in place before the page's player starts
const LOAD_TIMEOUT_MS = 45000; // includes sitting through an ad
const SAMPLE_KEEP_MS = 90000;
const CAPTURE_SLACK_SEC = 0.25; // more than this between the sound captured and the video played: a stall
const READ_TIMEOUT_MS = 2000;

export class Standby {
  /** @param {HTMLElement} playerEl YouTube's #movie_player  @param {string} videoId */
  constructor(playerEl, videoId) {
    this.id = videoId;
    this.feeding = false;
    this.started = false; // fed at all (playing from its start)
    this.fedMs = 0; // wall time spent feeding
    this.feedSince = 0;
    this.ready = false;
    this.error = null;
    this.duration = null;
    this.samples = []; // { epoch, t, rate, playing } while feeding: the adopting Lookahead's time map
    this.guarded = null;
    this.capturing = false;
    this.createdAt = Date.now();
    const f = document.createElement('iframe');
    f.className = 'kk-hidden-player';
    f.allow = 'autoplay; encrypted-media';
    f.src = hiddenPlayerUrl(videoId, 0);
    hiddenHost(playerEl).appendChild(f); // not in the player: YouTube moves it (youtube.js)
    this.iframe = f;
    // anything this copy plays before it feeds would be heard in the current song's backing track
    // (the frame's elements aren't instances of this window's HTMLMediaElement)
    this.onMedia = (e) => { if (!this.feeding && typeof e.target?.muted === 'boolean') e.target.muted = true; };
    this.timer = setInterval(() => this.#tick(), TICK_MS);
  }

  #video() {
    const doc = this.iframe?.contentDocument;
    return doc?.querySelector('#movie_player video') || doc?.querySelector('video') || null;
  }

  #tick() {
    const doc = this.iframe?.contentDocument;
    if (!doc || doc.location.href === 'about:blank') return;
    if (this.guarded !== doc) {
      this.guarded = doc;
      for (const type of ['loadstart', 'loadedmetadata', 'play', 'playing', 'volumechange']) {
        doc.addEventListener(type, this.onMedia, true);
      }
    }
    const v = this.#video();
    if (this.feeding) { this.#sample(v); return; }
    if (v && !v.muted) v.muted = true;
    if (this.capturing) return; // playing its start (muted) on purpose
    if (this.started) { this.ready = !!v; return; } // fed, now paused where it stopped
    const ad = isAdShowing(doc.getElementById('movie_player'));
    const s = standbyStep(v && { readyState: v.readyState, t: v.currentTime, paused: v.paused, duration: v.duration, ad });
    if (s.action === 'pause') v.pause();
    else if (s.action === 'rewind') v.currentTime = 0;
    this.ready = s.ready;
    if (s.ready) this.duration = v.duration;
    if (!s.ready && !this.error) {
      const errText = (!v || v.readyState < 1) ? playerErrorText(doc) : '';
      if (errText) this.error = `YouTube: ${errText}`;
      else if (Date.now() - this.createdAt > LOAD_TIMEOUT_MS) this.error = 'the next song did not load';
    }
  }

  #sample(v) {
    if (!v) return;
    const now = Date.now();
    this.samples.push({ epoch: now, t: v.currentTime, rate: v.playbackRate, playing: !v.paused });
    while (this.samples.length && now - this.samples[0].epoch > SAMPLE_KEEP_MS) this.samples.shift();
  }

  /** For the current song's look-ahead core. */
  status() {
    return { id: this.id, ready: this.ready && !this.error, feeding: this.feeding };
  }

  /**
   * Its first `seconds`, as its own audio stream (it plays muted meanwhile: none of it is heard or
   * reaches the tab's sound). Then it waits at its start again.
   * @returns {Promise<{ left: Float32Array, right: Float32Array, rate: number }|null>} null if it
   *   couldn't be had cleanly (an ad, a stall, or the video not ready)
   */
  async capture(seconds) {
    const v = this.#video();
    if (!v || !this.ready || this.error || this.feeding || this.started || this.capturing || typeof v.captureStream !== 'function'
      || typeof MediaStreamTrackProcessor !== 'function') return null;
    this.capturing = true;
    this.ready = false;
    let track = null, reader = null;
    try {
      v.muted = true;
      if (v.currentTime > 0.05) {
        v.currentTime = 0;
        await new Promise((r) => { v.addEventListener('seeked', r, { once: true }); setTimeout(r, 3000); });
        if (!this.capturing) return null;
      }
      track = v.captureStream().getAudioTracks()[0];
      if (!track) return null;
      reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      const t0 = v.currentTime;
      await v.play();
      const L = [], R = [];
      let n = 0, rate = 0;
      const deadline = Date.now() + (seconds + 15) * 1000;
      while (v.currentTime - t0 < seconds && Date.now() < deadline && this.capturing) {
        const got = await Promise.race([reader.read(), new Promise((r) => setTimeout(() => r(null), READ_TIMEOUT_MS))]);
        if (!got || got.done || !this.capturing) { got?.value?.close(); return null; }
        const a = got.value;
        rate = a.sampleRate;
        const l = new Float32Array(a.numberOfFrames), r = new Float32Array(a.numberOfFrames);
        a.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
        a.copyTo(r, { planeIndex: a.numberOfChannels > 1 ? 1 : 0, format: 'f32-planar' });
        a.close();
        L.push(l); R.push(r);
        n += l.length;
        if (isAdShowing(this.iframe?.contentDocument?.getElementById('movie_player'))) return null;
      }
      // reset or handed over meanwhile: the copy isn't ours to pause any more
      if (!this.capturing) return null;
      const played = v.currentTime - t0;
      v.pause();
      if (played < seconds || !rate) return null;
      // sound captured before the video started: the extra samples, from the start
      const extra = n - Math.round(played * rate);
      if (Math.abs(extra) > CAPTURE_SLACK_SEC * rate) return null;
      const join = (parts) => {
        const out = new Float32Array(Math.max(n, n - extra));
        let at = extra < 0 ? -extra : 0; // sound missing at the start: silence there
        for (const p of parts) { out.set(p, at); at += p.length; }
        return extra > 0 ? out.subarray(extra) : out;
      };
      return { left: join(L), right: join(R), rate };
    } catch (err) {
      console.warn('karaoke: capturing the next song\'s start failed', err);
      return null;
    } finally {
      reader?.cancel().catch(() => {});
      track?.stop();
      // still capturing: ended here, so back to waiting at its start (else reset, cue or takeOver
      // stopped it, and the copy is where they left it, maybe playing as the next song's)
      if (this.capturing && v && this.iframe) { v.pause(); v.currentTime = 0; v.muted = true; }
      this.capturing = false;
    }
  }

  /** Waits, paused and muted, at `t` (s): where its look-ahead starts after a prefilled skip. */
  cue(t) {
    const v = this.#video();
    if (!v) return;
    this.capturing = false;
    this.pause();
    v.muted = true;
    v.currentTime = t;
    this.started = true;
    this.fedMs = 0;
    this.samples = [];
  }

  /** Plays into the pipeline, from its start the first time. */
  feed() {
    const v = this.#video();
    if (!v || this.feeding) return;
    this.capturing = false;
    if (!this.started && v.currentTime > 0.3) v.currentTime = 0;
    this.started = true;
    this.feeding = true;
    this.feedSince = Date.now();
    v.muted = false;
    v.play().catch(() => {});
  }

  pause() {
    const v = this.#video();
    if (this.feeding) this.fedMs += Date.now() - this.feedSince;
    this.feeding = false;
    v?.pause();
  }

  /** Back to waiting at its start (whatever it fed was flushed). */
  reset() {
    this.capturing = false; // a capture under way stops, leaving the copy to this
    this.pause();
    const v = this.#video();
    if (v) { v.muted = true; v.currentTime = 0; }
    this.started = false;
    this.fedMs = 0;
    this.samples = [];
  }

  /**
   * Hands the iframe to the next song's Lookahead; this object is done.
   * @param {{ fedMs?: number }} [o] fedMs: how much of its start the pipeline holds (a prefill)
   */
  takeOver({ fedMs = null } = {}) {
    this.capturing = false;
    this.pause();
    clearInterval(this.timer);
    this.#unguard();
    const out = { iframe: this.iframe, video: this.#video(), fedMs: fedMs ?? (this.started ? this.fedMs : 0), samples: this.samples };
    this.iframe = null;
    return out;
  }

  #unguard() {
    if (!this.guarded) return;
    for (const type of ['loadstart', 'loadedmetadata', 'play', 'playing', 'volumechange']) {
      this.guarded.removeEventListener(type, this.onMedia, true);
    }
    this.guarded = null;
  }

  destroy() {
    this.capturing = false;
    clearInterval(this.timer);
    try { this.#unguard(); } catch { /* the frame's document is gone */ }
    this.iframe?.remove();
    this.iframe = null;
  }
}
