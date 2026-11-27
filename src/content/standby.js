// The next queued song's hidden copy, loaded near the end of the current song (shared/queue.js).
// It stays muted, sits through its ad, and waits paused at its start; in the current song's last
// L seconds it plays into the AI pipeline (feed), and the next song's Lookahead then adopts it.

import { hiddenPlayerUrl, isAdShowing } from './youtube.js';
import { standbyStep } from '../shared/queue.js';
import { playerErrorText } from './lookahead.js';

const TICK_MS = 100; // the mute guard must be in place before the page's player starts
const LOAD_TIMEOUT_MS = 45000; // includes sitting through an ad
const SAMPLE_KEEP_MS = 90000;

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
    this.createdAt = Date.now();
    const f = document.createElement('iframe');
    f.className = 'kk-hidden-player';
    f.allow = 'autoplay; encrypted-media';
    f.src = hiddenPlayerUrl(videoId, 0);
    playerEl.appendChild(f);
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

  /** Plays into the pipeline, from its start the first time. */
  feed() {
    const v = this.#video();
    if (!v || this.feeding) return;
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
    this.pause();
    const v = this.#video();
    if (v) { v.muted = true; v.currentTime = 0; }
    this.started = false;
    this.fedMs = 0;
    this.samples = [];
  }

  /** Hands the iframe to the next song's Lookahead; this object is done. */
  takeOver() {
    this.pause();
    clearInterval(this.timer);
    this.#unguard();
    const out = { iframe: this.iframe, video: this.#video(), fedMs: this.started ? this.fedMs : 0, samples: this.samples };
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
    clearInterval(this.timer);
    try { this.#unguard(); } catch { /* the frame's document is gone */ }
    this.iframe?.remove();
    this.iframe = null;
  }
}
