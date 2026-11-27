// Collapsible karaoke control panel in the top-right corner of the player.

import { qrSvg } from './qr-svg.js';

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export class Panel {
  /**
   * @param {HTMLElement} playerEl
   * @param {{ onParams(p: object): void, onOffset(d: number|'reset'): void, onSearch(q: string): void,
   *           onChoose(id: number): void, onBand(on: boolean): void, onOpenSetup(): void,
   *           onEngine(engine: 'ai'|'classic'): void, onAutoSync(enabled: boolean): void,
   *           onTranscription(on: boolean): void, onDismissMismatch(): void,
   *           onNext(): void, onQueueMove(id: string, delta: number): void, onQueueRemove(id: string): void }} handlers
   */
  constructor(playerEl, handlers) {
    this.h = handlers;
    this.root = document.createElement('div');
    this.root.className = 'kk-panel kk-collapsed'; // starts collapsed so it doesn't cover the lyrics
    this.root.innerHTML = `
      <button class="kk-toggle" type="button" aria-expanded="false">Karaoke</button>
      <div class="kk-body">
        <div class="kk-queue">
          <div class="kk-row kk-queue-head"><span>Up next</span>
            <button type="button" class="kk-next" title="Skip to the next song in the queue now">⏭ Skip song</button></div>
          <label class="kk-row kk-shuffle" title="When a song ends, the next one is picked at random from the queue"><input type="checkbox" data-param="shuffle"> Random order</label>
          <ol class="kk-queue-list"></ol>
          <div class="kk-queue-note"></div>
        </div>
        <div class="kk-party">
          <button type="button" class="kk-party-toggle" title="People in the room scan a QR code with their phone to add songs and use the controls">📱 Start phone queue</button>
          <div class="kk-party-body" hidden>
            <div class="kk-party-status"></div>
            <div class="kk-party-qr"></div>
            <div class="kk-party-url"></div>
            <button type="button" class="kk-party-show">Show QR on the video</button>
          </div>
        </div>
        <label class="kk-row">Vocal remover
          <select class="kk-engine"><option value="ai">AI</option><option value="classic">Classic</option></select></label>
        <div class="kk-engine-status"></div>
        <div class="kk-engine-detail"></div>
        <label>Singer's voice <output data-out="strength"></output>
          <input type="range" min="0" max="100" step="1" data-param="strength" data-invert></label>
        <label class="kk-row"><input type="checkbox" data-param="micOn"> Microphone on</label>
        <label class="kk-row kk-mic-pick" hidden>Mic <select class="kk-mic-device"></select></label>
        <div class="kk-mic-note"></div>
        <div class="kk-mic-delay"></div>
        <label>Mic volume <output data-out="micGain"></output>
          <input type="range" min="0" max="200" step="1" data-param="micGain"></label>
        <label>Reverb <output data-out="reverb"></output>
          <input type="range" min="0" max="100" step="1" data-param="reverb"></label>
        <label class="kk-row"><input type="checkbox" class="kk-autosync"> Auto-sync lyrics</label>
        <div class="kk-autosync-status"></div>
        <div class="kk-asr-status"></div>
        <label class="kk-row"><input type="checkbox" class="kk-aitiming"> AI word timing (experimental)</label>
        <div class="kk-aitiming-status"></div>
        <div class="kk-row"><button type="button" class="kk-report">Copy sync report</button><span class="kk-report-note"></span></div>
        <textarea class="kk-report-text" readonly hidden></textarea>
        <div class="kk-group">Lyrics timing <output class="kk-offset"></output>
          <div class="kk-row">
            <button type="button" data-offset="-0.5">−0.5 s</button>
            <button type="button" data-offset="0.5">+0.5 s</button>
            <button type="button" data-offset="reset">Reset</button>
          </div>
        </div>
        <label class="kk-row"><input type="checkbox" class="kk-band-toggle"> Hide lyrics printed in the video</label>
        <label class="kk-row" title="Colours each singer's lines in duets and labels them (男 / 女, or M / F). Parts sung at the same time show either way."><input type="checkbox" data-param="duets"> Duet singers (experimental)</label>
        <div class="kk-track"></div>
        <div class="kk-transcribe" hidden>
          <div class="kk-transcribe-note"></div>
          <div class="kk-row">
            <button type="button" class="kk-use-transcription">Use transcription</button>
            <button type="button" class="kk-no-transcription">No</button>
            <button type="button" class="kk-back-lyrics">Back to lyrics</button>
          </div>
        </div>
        <form class="kk-search kk-row"><input type="search" placeholder="Search lyrics: artist song"><button type="submit">Search</button></form>
        <ul class="kk-results"></ul>
        <div class="kk-status" role="status"></div>
        <button type="button" class="kk-setup">Microphone setup</button>
      </div>`;
    playerEl.appendChild(this.root);
    this.#wire();
  }

  #q(sel) { return this.root.querySelector(sel); }

  #wire() {
    // Keep clicks and keys inside the panel away from YouTube's player shortcuts.
    for (const type of ['click', 'dblclick', 'mousedown', 'keydown', 'keyup', 'keypress', 'wheel']) {
      this.root.addEventListener(type, (e) => e.stopPropagation());
    }
    const toggle = this.#q('.kk-toggle');
    toggle.addEventListener('click', () => {
      const open = this.root.classList.toggle('kk-collapsed') === false;
      toggle.setAttribute('aria-expanded', String(open));
    });
    for (const input of this.root.querySelectorAll('[data-param]')) {
      input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => {
        const key = input.dataset.param;
        // data-invert: the slider shows 1 − the setting (the singer's voice = 1 − vocal removal)
        const shown = Number(input.value) / 100;
        const value = input.type === 'checkbox' ? input.checked : 'invert' in input.dataset ? 1 - shown : shown;
        this.#showValue(key, shown);
        this.h.onParams({ [key]: value });
      });
    }
    for (const b of this.root.querySelectorAll('[data-offset]')) {
      b.addEventListener('click', () => {
        const v = b.dataset.offset;
        this.h.onOffset(v === 'reset' ? 'reset' : Number(v));
      });
    }
    this.#q('.kk-band-toggle').addEventListener('change', (e) => this.h.onBand(e.target.checked));
    this.#q('.kk-setup').addEventListener('click', () => this.h.onOpenSetup());
    this.#q('.kk-engine').addEventListener('change', (e) => this.h.onEngine(e.target.value));
    this.micDevice = '';
    this.#q('.kk-mic-device').addEventListener('change', (e) => {
      this.micDevice = e.target.value;
      if (this.mic) this.mic.pending = true;
      this.#showMic();
      this.h.onParams({ micDevice: this.micDevice });
    });
    this.#q('.kk-autosync').addEventListener('change', (e) => this.h.onAutoSync(e.target.checked));
    this.#q('.kk-aitiming').addEventListener('change', (e) => this.h.onAiTiming(e.target.checked));
    this.#q('.kk-report').addEventListener('click', () => this.h.onCopyReport());
    this.#q('.kk-use-transcription').addEventListener('click', () => this.h.onTranscription?.(true));
    this.#q('.kk-back-lyrics').addEventListener('click', () => this.h.onTranscription?.(false));
    this.#q('.kk-no-transcription').addEventListener('click', () => this.h.onDismissMismatch?.());
    this.#q('.kk-next').addEventListener('click', () => this.h.onNext?.());
    this.#q('.kk-party-show').addEventListener('click', () => this.h.onPartyShow?.());
    this.partyOn = false;
    this.#q('.kk-party-toggle').addEventListener('click', () => this.h.onParams({ party: !this.partyOn }));
    this.#q('.kk-queue-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      const id = b?.closest('li')?.dataset.id;
      if (!id) return;
      if (b.dataset.act === 'remove') this.h.onQueueRemove?.(id);
      else if (b.dataset.act === 'top') this.h.onQueueTop?.(id);
      else this.h.onQueueMove?.(id, b.dataset.act === 'up' ? -1 : 1);
    });
    this.#q('.kk-search').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = this.#q('.kk-search input').value.trim();
      if (q) this.h.onSearch(q);
    });
  }

  #showValue(key, value) {
    const out = this.#q(`[data-out="${key}"]`);
    if (out) out.textContent = `${Math.round(value * 100)}%`;
  }

  setParams(p) {
    if ('micDevice' in p) { this.micDevice = p.micDevice || ''; this.#showMic(); }
    for (const input of this.root.querySelectorAll('[data-param]')) {
      const key = input.dataset.param;
      if (!(key in p)) continue;
      if (input.type === 'checkbox') input.checked = !!p[key];
      else {
        const shown = 'invert' in input.dataset ? 1 - p[key] : p[key];
        input.value = String(Math.round(shown * 100));
        this.#showValue(key, shown);
      }
    }
  }

  setOffset(sec) {
    const sign = sec > 0 ? '+' : sec < 0 ? '−' : '';
    const hint = sec > 0 ? ' (later)' : sec < 0 ? ' (earlier)' : '';
    this.#q('.kk-offset').textContent = `${sign}${Math.abs(sec).toFixed(1)} s${hint}`;
  }

  setReportNote(text) {
    this.#q('.kk-report-note').textContent = text;
  }

  /** Clipboard unavailable: show the report so it can be selected and copied by hand. */
  showReportText(text) {
    const ta = this.#q('.kk-report-text');
    ta.hidden = false;
    ta.value = text;
    ta.select();
    this.setReportNote('Select all and copy, then paste it to Claude');
  }

  setSearchText(text) {
    this.#q('.kk-search input').value = text;
  }

  setBand(on) {
    this.#q('.kk-band-toggle').checked = on;
  }

  /** @param {{ choice: 'ai'|'classic', engine, engineState, progress, failReason, fallbackReason }} e */
  setEngine({ choice, engine, engineState, progress, failReason, failDetail, fallbackReason }) {
    this.#q('.kk-engine').value = choice;
    let text = '';
    if (choice === 'classic') text = 'Classic';
    else if (failReason || fallbackReason) text = `AI unavailable: ${failReason || fallbackReason} — using Classic`;
    else if (engineState === 'loading' && progress?.phase === 'download') {
      text = `Downloading AI model ${Math.floor((progress.fraction || 0) * 100)}%`;
    } else if (engineState === 'loading') text = 'Starting AI…';
    else if (engineState === 'ready' && engine === 'ai') text = 'AI ready';
    else if (engineState === 'ready') text = 'AI ready — starting…';
    this.#q('.kk-engine-status').textContent = text;
    // technical detail for troubleshooting (exact error and where WebGPU is visible)
    this.#q('.kk-engine-detail').textContent = choice === 'ai' && failReason ? failDetail || '' : '';
  }

  /** Whisper status: download, ready (lines matched), or why it's unavailable. Hidden outside AI mode. */
  setTranscription({ state, progress, failReason, matched, ai, heard = 0 }) {
    let text = '';
    if (state === 'failed') text = `Transcription unavailable: ${failReason} — syncing by loudness only`;
    else if (!ai) text = '';
    else if (state === 'loading' && progress) text = `Transcription: downloading model ${Math.floor(progress * 100)}%`;
    else if (state === 'loading') text = 'Transcription: starting…';
    else if (state === 'ready' && matched) text = `Transcription: matched ${matched} lyric lines`;
    else if (state === 'ready' && heard) {
      // working, just nothing recognisable yet (chants, ad-libs, mixed-language hooks)
      text = `Transcription: ${heard} sung part${heard === 1 ? '' : 's'} heard, no lyric lines recognised yet`;
    } else if (state === 'ready') text = 'Transcription: waiting for singing…';
    this.#q('.kk-asr-status').textContent = text;
  }

  /** Lyrics timed from the singing (experimental): model download, lines timed, or why it's off. */
  setAiTiming({ enabled, ai, state, progress, failReason, timed = 0, total = 0 }) {
    this.#q('.kk-aitiming').checked = enabled;
    let text = '';
    if (!enabled) text = '';
    else if (state === 'failed') text = `AI timing unavailable: ${failReason}`;
    else if (!ai) text = 'AI timing needs AI mode';
    else if (state === 'loading' && progress) text = `AI timing: downloading model ${Math.floor(progress * 100)}%`;
    else if (state === 'loading') text = 'AI timing: starting…';
    else if (state === 'ready' && timed) text = `AI timing: ${timed} of ${total} lines timed from the singing`;
    else if (state === 'ready') text = 'AI timing: listening for the lyrics…';
    this.#q('.kk-aitiming-status').textContent = text;
  }

  /** @param {{ enabled: boolean, aiActive: boolean, state: string|null, offset: number|null, heard?: number }} a */
  setAutoSync({ enabled, aiActive, state, offset, heard = 0 }) {
    this.#q('.kk-autosync').checked = enabled;
    const fmt = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)} s`;
    let text;
    if (!enabled) text = 'Auto-sync: off';
    else if (!aiActive) text = offset !== null ? `Auto-sync: saved ${fmt(offset)}` : 'Auto-sync needs AI mode';
    else if (state === 'locked') text = `Auto-sync: locked ${fmt(offset)}`;
    else if (state === 'tentative') text = `Auto-sync: first guess ${fmt(offset)}`;
    // it analyses the song's own vocals (separated by the AI), not the microphone
    else text = `Auto-sync: analysing the song's vocals… (${Math.round(heard)} s heard)`;
    this.#q('.kk-autosync-status').textContent = text;
  }

  setStatus({ mono, micError, mayNotMatch, noLyrics, trackLabel, error, searching, micLatencyMs,
    mismatch = false, transcribing = false, canGoBack = false, canTranscribe = false, hasLyrics = false,
    aiDown = false, asrState = null, asrFailReason = null, micDevices = null, micDeviceInUse = null, micPending = false }) {
    // lyrics from transcription: offered when the lyrics don't match, always available, and back
    const offer = mismatch && !transcribing;
    this.#q('.kk-transcribe').hidden = !canTranscribe;
    this.#q('.kk-transcribe-note').textContent = offer ? "Lyrics don't seem to match — use transcription?"
      : transcribing && aiDown ? "Transcription needs the AI vocal remover, which isn't running"
      : transcribing && asrState === 'failed' ? `Transcription isn't available: ${asrFailReason || 'it failed to start'}` : '';
    this.#q('.kk-use-transcription').hidden = transcribing;
    this.#q('.kk-no-transcription').hidden = !offer;
    this.#q('.kk-back-lyrics').hidden = !(transcribing && canGoBack);
    this.mic = { choices: micDevices, inUse: micDeviceInUse, pending: micPending };
    this.#showMic();
    this.#q('.kk-mic-delay').textContent = typeof micLatencyMs === 'number'
      ? `Mic delay ≈ ${micLatencyMs} ms${micLatencyMs > 80 ? ' — wired headphones help' : ''}` : '';
    this.#q('.kk-track').textContent = trackLabel ? `Lyrics: ${trackLabel}` : '';
    const lines = [];
    if (error) lines.push(`Audio couldn't start: ${error}`);
    if (micError === 'denied') lines.push('Allow the mic: open Microphone setup below');
    if (micError === 'unavailable') lines.push('No microphone found: connect one, then open Microphone setup');
    if (mono) lines.push("This video is mono: the Classic remover can't take out its vocals (AI can)");
    if (searching) lines.push('Looking for lyrics…');
    if (noLyrics) lines.push('No lyrics found — try searching');
    if (mayNotMatch) lines.push('Lyrics may not match this video');
    this.#q('.kk-status').textContent = lines.join('\n');
  }

  /** The mic picker: the inputs the audio side found, the saved choice, and what's really open. */
  #showMic() {
    const { choices, inUse, pending } = this.mic || {};
    const select = this.#q('.kk-mic-device');
    this.#q('.kk-mic-pick').hidden = !choices?.length;
    if (!choices?.length) { this.#q('.kk-mic-note').textContent = ''; return; }
    const saved = this.micDevice;
    const known = choices.some((c) => c.id === saved);
    const options = known ? choices : [...choices, { id: saved, label: 'Saved mic (not connected)' }];
    // rebuilt only when the list changes: status arrives often and would close an open dropdown
    const key = JSON.stringify(options);
    if (select.dataset.key !== key) {
      select.dataset.key = key;
      select.replaceChildren(...options.map((c) => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.label;
        return o;
      }));
    }
    select.value = saved;
    const nameOf = (id) => choices.find((c) => c.id === id)?.label ?? 'the default';
    this.#q('.kk-mic-note').textContent = pending || inUse === null || inUse === saved ? ''
      : !known ? `Your saved mic isn't connected: using ${nameOf(inUse)}`
        : `Couldn't open ${nameOf(saved)}: using ${nameOf(inUse)}`;
  }

  /**
   * The song queue. ready: the first song's hidden copy is loaded, so it starts with no wait.
   * @param {Array<{ id: string, title: string }>} songs
   */
  /**
   * The phone queue's state: off, starting, not set up yet, or running (its join link and QR code).
   * @param {{ on: boolean, running: boolean, joinUrl: string|null, shown: boolean,
   *   host?: { state: string, error?: string|null }|null }} p  host: Chrome's copy of the server
   */
  setParty({ on, running, joinUrl, shown, host = null }) {
    this.partyOn = on;
    const toggle = this.#q('.kk-party-toggle');
    toggle.textContent = on ? '📱 Stop phone queue' : '📱 Start phone queue';
    toggle.classList.toggle('kk-on', on);
    const body = this.#q('.kk-party-body');
    body.hidden = !on;
    if (!on) return;
    const state = host?.state;
    this.#q('.kk-party-status').textContent = running
      ? 'Scan with a phone on this Wi-Fi to add songs and use the controls:'
      : state === 'missing'
        ? `One-time setup first: in the extension's folder (the one loaded in chrome://extensions), open party and double-click "Install phone queue.command" (or run npm run party:install). It starts by itself once that's done. If the setup can't find the extension: npm run party:install -- --id ${globalThis.chrome?.runtime?.id ?? '<its ID>'}`
        : state === 'failed'
          ? `The phone queue didn't start${host.error ? `: ${host.error}` : ''}. Press Stop, then Start to try again.`
          : state === 'starting' && host?.error
            ? `Can't reach the phone queue's relay yet (${host.error}). Trying again…`
            : 'Starting the phone queue…';
    const qr = this.#q('.kk-party-qr');
    if (qr.dataset.url !== (joinUrl || '')) {
      qr.dataset.url = joinUrl || '';
      qr.replaceChildren(...(running && joinUrl ? [qrSvg(joinUrl)] : []));
    }
    this.#q('.kk-party-url').textContent = running && joinUrl ? joinUrl : '';
    const show = this.#q('.kk-party-show');
    show.hidden = !(running && joinUrl);
    show.textContent = shown ? 'Hide QR on the video' : 'Show QR on the video';
  }

  /** @param {{ ready?: boolean, instant?: boolean }} o ready: the next song is loaded; instant:
   *   its start is separated too, so skipping to it starts it at once */
  setQueue(songs, { ready = false, instant = false } = {}) {
    const list = this.#q('.kk-queue-list');
    this.#q('.kk-next').disabled = songs.length === 0;
    this.#q('.kk-queue-note').textContent = songs.length === 0
      ? 'Queue songs with the "+ Karaoke queue" button under any video (another tab works too)'
      : instant ? 'Next song ready: it starts at once, whenever you skip to it'
        : ready ? 'Next song ready: it starts as soon as this one ends' : '';
    const btn = (act, text, label, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.act = act;
      b.textContent = text;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = disabled;
      return b;
    };
    list.replaceChildren(...songs.map((song, i) => {
      const li = document.createElement('li');
      li.dataset.id = song.id;
      const name = document.createElement('span');
      name.className = 'kk-queue-title';
      name.textContent = song.title || song.id;
      if (song.singer) {
        const who = document.createElement('span');
        who.className = 'kk-queue-singer';
        who.textContent = ` · ${song.singer}`;
        name.append(who);
      }
      // the title, then its buttons on a line of their own (⤒ Play next: to the top, not ⏭ Skip)
      const row = document.createElement('div');
      row.className = 'kk-queue-row';
      row.append(btn('top', '⤒ Play next', 'Play this song next: move it to the top', i === 0), btn('up', '↑', 'Move up', i === 0),
        btn('down', '↓', 'Move down', i === songs.length - 1), btn('remove', '✕', 'Remove from the queue', false));
      li.append(name, row);
      return li;
    }));
  }

  /** @param {Array<{ id: number, trackName: string, artistName: string, duration: number }>|null} tracks */
  showResults(tracks) {
    const ul = this.#q('.kk-results');
    if (!tracks) { ul.replaceChildren(); return; }
    if (tracks.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'No timed lyrics found';
      ul.replaceChildren(li);
      return;
    }
    ul.replaceChildren(...tracks.map((t) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${t.artistName} – ${t.trackName} (${fmtTime(t.duration)})${t.hasWordSync ? ' · word timing' : ''}`;
      b.addEventListener('click', () => { this.h.onChoose(t.id); this.showResults(null); });
      li.appendChild(b);
      return li;
    }));
  }

  destroy() {
    this.root.remove();
  }
}
