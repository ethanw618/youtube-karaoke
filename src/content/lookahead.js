// Look-ahead playback on the page: a hidden embedded copy of the video plays L seconds ahead and
// feeds the AI. All decisions come from lookahead-core.js; this file only observes and acts.

import * as M from '../shared/messages.js';
import { initialLookahead, lookaheadStep } from './lookahead-core.js';
import { isAdShowing, hiddenPlayerUrl, isSameVideo, hiddenHost } from './youtube.js';

const TICK_MS = 250;
const LOAD_TIMEOUT_MS = 15000;
const SAMPLE_KEEP_MS = 90000;

export class Lookahead {
  /**
   * @param {HTMLElement} playerEl  YouTube's #movie_player
   * @param {HTMLVideoElement} videoEl  the visible video
   * @param {string} videoId
   * @param {{ send: (msg) => void, onCountdown: (c: { seconds: number|null, waiting?: string }) => void,
   *   onFallback: (reason: string) => void }} hooks
   * @param {{ adopt?: { iframe: HTMLIFrameElement, video: HTMLVideoElement|null, fedMs: number, samples: object[] } }} [opts]
   *   adopt: this song's hidden copy, loaded (and maybe already fed) by the song queue (standby.js)
   */
  constructor(playerEl, videoEl, videoId, hooks, { adopt = null } = {}) {
    this.player = playerEl;
    this.video = videoEl;
    this.videoId = videoId;
    this.hooks = hooks;
    this.state = initialLookahead();
    this.L = 10;
    this.iframe = null;
    this.hidden = null;
    this.createdAt = 0;
    this.timer = 0;
    this.shouldMute = false;
    this.samples = []; // { epoch, t, rate, playing } of the hidden copy, for auto-sync time mapping
    this.adopted = adopt;
    this.next = null; // the next queued song's hidden copy (Standby), once it's loading
    this.ignoreSeekUntil = 0; // our own seek of the visible video (aligned start) isn't a user seek
    this.onSeeking = () => {
      if (Date.now() < this.ignoreSeekUntil) return;
      this.#step({ kind: 'seeked', seekTo: this.video.currentTime });
    };
    this.onPlayPause = () => this.#step({ kind: 'tick' }); // react to pause/play at once, not on the next tick
    this.onVolume = () => { if (this.shouldMute && !this.video.muted) this.video.muted = true; };
  }

  get active() {
    return this.state.phase !== 'off' && this.state.phase !== 'failed';
  }

  start(L) {
    this.L = L;
    const adopted = this.adopted;
    this.adopted = null;
    if (adopted && !this.iframe) {
      this.iframe = adopted.iframe;
      this.hidden = adopted.video;
      this.samples = [...adopted.samples];
      this.createdAt = Date.now();
    }
    if (!this.iframe) this.#createIframe();
    this.video.addEventListener('seeking', this.onSeeking);
    this.video.addEventListener('volumechange', this.onVolume);
    this.video.addEventListener('pause', this.onPlayPause);
    this.video.addEventListener('play', this.onPlayPause);
    this.#step(adopted ? { kind: 'adopt', fedMs: adopted.fedMs, startT: 0 } : { kind: 'start' });
    clearInterval(this.timer);
    this.timer = setInterval(() => this.#step({ kind: 'tick' }), TICK_MS);
  }

  /** The next queued song's hidden copy (or null): fed into the pipeline as this song ends. */
  setNext(standby) {
    this.next = standby;
  }

  /** @param {{ handover?: boolean }} [o] handover: on to the queue's next song, whose start the pipeline holds */
  stop({ handover = false } = {}) {
    clearInterval(this.timer);
    this.timer = 0;
    if (handover) this.#step({ kind: 'stop', handover: true });
    else if (this.state.phase !== 'off') this.#step({ kind: 'stop' });
    this.next = null;
    this.#unlisten();
    this.iframe?.remove();
    this.iframe = null;
    this.hidden = null;
  }

  #unlisten() {
    this.video.removeEventListener('seeking', this.onSeeking);
    this.video.removeEventListener('volumechange', this.onVolume);
    this.video.removeEventListener('pause', this.onPlayPause);
    this.video.removeEventListener('play', this.onPlayPause);
  }

  /** Content time (s) of the hidden copy at a wall-clock moment, or null if unknown. */
  contentTimeAt(epochMs) {
    let best = null;
    for (const s of this.samples) {
      if (s.epoch <= epochMs) best = s;
      else break;
    }
    if (!best) return null;
    const dt = (epochMs - best.epoch) / 1000;
    if (dt > 2) return null; // too far from any observation
    return best.playing ? best.t + dt * best.rate : best.t;
  }

  #createIframe() {
    const start = Math.floor(this.video.currentTime || 0);
    const f = document.createElement('iframe');
    f.className = 'kk-hidden-player';
    f.allow = 'autoplay; encrypted-media';
    f.src = hiddenPlayerUrl(this.videoId, start);
    hiddenHost(this.player).appendChild(f); // not in the player: YouTube moves it (youtube.js)
    this.iframe = f;
    this.createdAt = Date.now();
  }

  #findHidden() {
    if (this.hidden && this.hidden.isConnected) return this.hidden;
    const doc = this.iframe?.contentDocument;
    const v = doc?.querySelector('#movie_player video') || doc?.querySelector('video');
    if (v) this.hidden = v;
    return this.hidden;
  }

  #observeHidden() {
    const doc = this.iframe?.contentDocument;
    const v = this.#findHidden();
    // YouTube moved the hidden page on to another video (autoplay at the end): treat as ended.
    if (doc && doc.location.href !== 'about:blank' && !isSameVideo(doc.location.href, this.videoId)) {
      if (v && !v.paused) v.pause();
      return { t: v?.duration || 0, paused: true, ad: false, ended: true, duration: v?.duration || 0, error: null };
    }
    if (!v || v.readyState < 1) {
      const errText = playerErrorText(doc);
      if (errText) return { t: 0, paused: true, ad: false, error: `YouTube: ${errText}` };
      if (Date.now() - this.createdAt > LOAD_TIMEOUT_MS) return { t: 0, paused: true, ad: false, error: 'the hidden player did not load' };
      return null;
    }
    if (v.muted) v.muted = false; // the hidden copy is the audio source (its volume follows your YouTube volume)
    const ad = isAdShowing(doc.getElementById('movie_player'));
    return { t: v.currentTime, paused: v.paused, ad, ended: v.ended, duration: v.duration, error: null };
  }

  #recordSample(hidden) {
    if (!hidden || hidden.ad) return;
    const now = Date.now();
    this.samples.push({ epoch: now, t: hidden.t, rate: this.hidden.playbackRate, playing: !hidden.paused });
    while (this.samples.length && now - this.samples[0].epoch > SAMPLE_KEEP_MS) this.samples.shift();
  }

  #step(partial) {
    const hidden = partial.kind === 'stop' ? null : this.#observeHidden();
    if (partial.kind === 'tick') this.#recordSample(hidden);
    const obs = {
      L: this.L,
      now: Date.now(),
      visible: { t: this.video.currentTime, paused: this.video.paused, ad: isAdShowing(this.player), ended: this.video.ended },
      hidden,
      next: this.next?.status() ?? null,
      ...partial,
    };
    const prev = this.state.phase;
    const { state, actions } = lookaheadStep(this.state, obs);
    this.state = state;
    // for the sync report: a jump, and each change of phase, with where the hidden copy is
    if (partial.kind === 'seeked' || state.phase !== prev) {
      this.hooks.onPhase?.({ kind: partial.kind, phase: state.phase, hiddenT: hidden?.t ?? null, hiddenPaused: hidden?.paused ?? null, seekTo: partial.seekTo ?? null });
    }
    for (const a of actions) this.#perform(a);
  }

  #perform(a) {
    const h = this.hidden;
    switch (a.type) {
      case 'pauseVisible': this.video.pause(); break;
      case 'playVisible':
        if (typeof a.at === 'number' && Math.abs(this.video.currentTime - a.at) > 0.03) {
          this.ignoreSeekUntil = Date.now() + 1500;
          this.video.currentTime = a.at; // start exactly L behind the hidden copy
        }
        this.video.play().catch(() => {});
        break;
      case 'muteVisible':
        this.shouldMute = a.on;
        this.video.muted = a.on;
        break;
      case 'dimVisible': this.video.style.filter = a.on ? 'brightness(0.35)' : ''; break;
      case 'seekHidden': if (h) h.currentTime = a.t; break;
      case 'playHidden': h?.play().catch(() => {}); break;
      case 'pauseHidden': h?.pause(); break;
      case 'visibleRate': this.video.playbackRate = a.rate; break;
      case 'feedNext': this.next?.feed(); break;
      case 'pauseNext': this.next?.pause(); break;
      case 'resetNext': this.next?.reset(); break;
      case 'audio': this.hooks.send({ type: M.AUDIO_CONTROL, op: a.op, value: a.value }); break;
      case 'countdown': this.hooks.onCountdown({ seconds: a.seconds, waiting: a.waiting }); break;
      case 'fallback':
        clearInterval(this.timer);
        this.timer = 0;
        this.#unlisten();
        this.iframe?.remove();
        this.iframe = null;
        this.hidden = null;
        this.hooks.onFallback(a.reason);
        break;
      default: break;
    }
  }
}

/** Text of a player error shown in the hidden page (only consulted while its video isn't playable). */
export function playerErrorText(doc) {
  if (!doc) return '';
  const el = doc.querySelector('.ytp-error, yt-playability-error-supported-renderers');
  const text = (el?.textContent || '').replace(/\s+/g, ' ').trim();
  return el && !el.hidden ? text.slice(0, 80) : '';
}
