// Content-script entry on youtube.com: wires the overlay, panel, look-ahead playback and lyrics
// auto-sync to the service worker.

import * as M from '../shared/messages.js';
import { manualOffsetFor, savedOffsetHolds } from '../shared/offset-rules.js';
import { parseLrc, buildLines } from '../lyrics/lrc.js';
import { buildSchedule, showTimes } from '../lyrics/schedule.js';
import { parseLyricsfile, linesFromLyricsfile } from '../lyrics/lyricsfile.js';
import { AutoSync } from '../lyrics/autosync.js';
import { matchTranscript, languageHint } from '../lyrics/match.js';
import { getPlayer, getVideo, getVideoId, isWatchUrl, isAdShowing, getVideoTitle } from './youtube.js';
import { Overlay } from './overlay.js';
import { Panel } from './panel.js';
import { Lookahead } from './lookahead.js';
import { lyricTime, syncEstimate, plausibleShifts, AI_FALLBACK_SEC } from './timing.js';
import { buildSyncReport } from './sync-report.js';
import { LiveTiming, betterReading } from '../lyrics/align/live.js';
import { latinLanguage } from '../lyrics/align/numbers.js';
import { displayLines } from '../lyrics/align/display.js';
import { TranscribedLyrics } from '../lyrics/transcribed.js';
import { singerMarks } from '../lyrics/singers.js';
import { cantoneseLetters } from '../lyrics/align/cantonese.js';
import { PitchFrames, PrintWindows, voicesFromLines, assignVoices, otherVoiceRuns, isDuet, heardLine } from '../lyrics/voices.js';
import { bracketRanges } from '../lyrics/backing.js';
import { Standby } from './standby.js';
import { QueueButton } from './queue-button.js';
import { QueueThumbs } from './queue-thumbs.js';
import { applyPartyOps, partyControls } from '../shared/party.js';
import { encodePcm16 } from '../shared/pcm.js';
import { loadQueue, editQueue, onQueueChange } from './queue-store.js';
import { addSong, removeSong, moveSong, isQueued, wantStandby, playNextSong, pickRandomNext } from '../shared/queue.js';

const pitch = new PitchFrames(); // pitch of the separated vocals (video time), for duets
const prints = new PrintWindows(); // and their voice prints (video time), for duets
// assignVoices keeps a line's voice from this long before its span starts: a span starting this
// much after the line appears keeps it from when it appears
const VOICE_SHOWN_LEAD = 0.3;
import { AiEvents } from './ai-events.js';

/** How AI timing got going for this video (sync report). */
const aiEvents = new AiEvents();
const videoNow = () => getVideo()?.currentTime ?? null;

const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
const AUTOSYNC_EVERY_MS = 2000;
// a duet's voices more often: a line's is fixed when it appears, soon after it's heard
const VOICES_EVERY_MS = 500;

const st = {
  offsetBase: null, // the auto-sync shift the manual offset was made at (null: none)
  emisCount: 0, emisDropped: 0, // timing model outputs used and dropped this video (sync report)
  on: false,
  params: { ...M.DEFAULT_PARAMS },
  audio: { latencySeconds: 0, mono: false, micError: null, error: null },
  engine: { engine: 'classic', engineState: null, progress: null, failReason: null, aiLatencySeconds: null },
  lyrics: { mayNotMatch: false, noLyrics: false, trackLabel: '', searching: false },
  videoId: null,
  videoReady: false, // title/duration known and no pre-roll ad: safe to start look-ahead
  lastTitle: '',
  offset: 0, // manual fine-tune (s, + = lyrics later)
  autoOffset: null, // auto-sync shift (s)
  autoState: null,
  loudGuess: null, // loudness auto-sync's locked offset: the AI's starting guess (AI timing on)
  voices: null, // a duet: each line's pitch, cleanness and tone (see updateVoices), or null when off
  voiceCentres: null, // a duet's two voices' typical pitches (Hz), once known
  prState: null, // voice prints: loading / ready / failed (offscreen)
  printsHeard: 0, // voice-print windows heard for these lyrics
  marked: false, // the lyrics say who sings (男：/女：…): pitch doesn't label lines
  autoHeard: 0, // seconds of the song's vocals auto-sync has analysed
  lines: [],
  asr: { state: null, progress: null, failReason: null },
  history: [], // timing in use every 2 s (sync report)
  live: null, // LiveTiming: lyrics timed from the singing (experimental)
  liveAlt: null, // the other reading of Chinese lyrics, tried alongside until one is heard better
  liveReading: null, // 'cantonese' | 'mandarin' | 'japanese' | 'latin' (sync report)
  liveAltReading: null,
  shown: null, // the lines last shown in live mode (video time)
  liveMode: false, // the schedule is in video time (some lines timed from the singing)
  al: { state: null, progress: null, failReason: null }, // the timing model in the offscreen document
  transcripts: [], // recent transcripts and their matches (for the panel and the sync report)
  matchedLines: 0,
  track: null,
  lyricsSource: null,
  savedAutoOffset: null,
  savedAutoBy: null, // what found the saved shift: 'ai' or 'loudness' (null: an older version)
  autoFromSave: false, // st.autoOffset is still the saved one
  videoInfo: null,
  autoSync: null,
  lookahead: null,
  fallbackReason: null, // look-ahead failed for this video (e.g. embedding blocked)
  waitingForAi: false, // visible video paused behind "Starting AI…"
  band: false,
  overlay: null,
  panel: null,
  raf: 0,
  syncTimer: 0,
  voiceTimer: 0,
  loadToken: 0,
  transcribed: null, // TranscribedLyrics: lyrics from what's sung (transcription mode), or null
  found: null, // the lyrics found for this video { res, mayNotMatch, hasLines }, to go back to
  mismatch: false, // the lyrics found don't seem to match the singing: the panel offers transcription
  mismatchDismissed: false, // the user said no (or went back) for this video
  transcribedShown: false, // the overlay has a schedule of transcribed lines (update it in place)
  queue: [], // the song queue (shared/queue.js), the same in every tab
  standby: null, // the next song's hidden copy (Standby), loaded near the end of this song
  standbyFailed: null, // a song whose hidden copy couldn't load: it gets an ordinary start
  handover: null, // { id, copy }: on to the next song, its hidden copy waiting for its look-ahead
  prefetch: null, // { id, title, res }: the next song's lyrics, looked up while this one plays
  advancing: false,
  nowSong: null, // the song last started from the queue ({ id, title, singer? }): who's singing
  party: { running: false, joinUrl: null, shown: false, busy: false, host: null, hostAt: 0 }, // the phone queue
};

const MISMATCH_SEC = 30; // s of singing heard with nothing placed before transcription is offered

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === M.PING) sendResponse(true);
  else if (msg.type === M.KARAOKE_STATE) setOn(msg.on);
  else if (msg.type === M.AUDIO_STATUS) onAudioStatus(msg);
  else if (msg.type === M.VOCAL_ACTIVITY) onVocalActivity(msg);
  else if (msg.type === M.TRANSCRIPT) onTranscript(msg);
  else if (msg.type === M.EMISSIONS) onEmissions(msg);
  else if (msg.type === M.VOICE_PRINTS) onVoicePrints(msg);
});

document.addEventListener('yt-navigate-finish', () => { onNavigate(); updateQueueButton(); });
// the song (not an ad) played to its end: on to the queue's next song (media events don't bubble)
document.addEventListener('ended', (e) => { if (e.target === getVideo()) onSongEnded(); }, true);

// ---------- the song queue ----------

const queueButton = new QueueButton({
  onToggle(song, queued) {
    editQueue((q) => (queued ? removeSong(q, song.id) : addSong(q, { id: song.id, title: getVideoTitle() })));
  },
  onPlayNext(song) {
    editQueue((q) => playNextSong(q, { id: song.id, title: getVideoTitle() }));
  },
});
// and a "+" on each sidebar video, the most visible place to pick the next song
const queueThumbs = new QueueThumbs({
  onToggle(song, queued) {
    editQueue((q) => (queued ? removeSong(q, song.id) : addSong(q, song)));
  },
});
loadQueue().then(onQueue);
onQueueChange(onQueue);

// ---------- the phone queue (party/server.mjs) ----------

const PARTY_EVERY_MS = 2000;
// the song on screen as last started from the queue, with who picked it (kept across a page load)
chrome.storage.local.get('nowSong').then(({ nowSong }) => { if (nowSong?.id) st.nowSong = nowSong; }).catch(() => {});
setInterval(partyTick, PARTY_EVERY_MS);

// Chrome's copy of the server (PARTY_HOST): started with the button, and again if it stopped (the
// service worker restarted) or wasn't set up yet (it is once party/install.mjs has run)
// (elsewhere: another copy had the port, and may be gone now; failed: tried again, slowly)
const PARTY_RESTART_MS = { off: 5000, missing: 10000, elsewhere: 5000, failed: 30000 };
async function partyHost(on) {
  st.party.host = await send({ type: M.PARTY_HOST, on }) ?? st.party.host;
  st.party.hostAt = Date.now();
  refreshParty();
}

/** With the phone queue on: the queue out to the phones, their requests in. */
async function partyTick() {
  if (!st.panel || !st.params.party || st.party.busy) return;
  st.party.busy = true;
  try {
    const id = st.videoId;
    const now = id ? { id, title: getVideoTitle(), singer: st.nowSong?.id === id ? st.nowSong.singer : undefined } : null;
    const paused = !!getVideo()?.paused && !st.handover;
    const r = await send({ type: M.PARTY_SYNC, queue: st.queue, now, shuffle: !!st.params.shuffle, paused });
    // through the relay: phones can connect only while it's reached (requests still come in)
    st.party.running = !!r?.ok && (!r.relay || r.relay.online);
    st.party.joinUrl = r?.ok ? r.joinUrl : null;
    if (r?.host) st.party.host = r.host;
    const wait = PARTY_RESTART_MS[st.party.host?.state ?? 'off'];
    if (!r?.ok && wait && Date.now() - (st.party.hostAt || 0) > wait) partyHost(true);
    if (r?.ok && r.ops.length) {
      await editQueue((q) => applyPartyOps(q, r.ops).queue);
      for (const c of partyControls(r.ops)) partyControl(c);
    }
  } finally {
    st.party.busy = false;
    refreshParty();
  }
}

/** A phone's playback controls: skip, pause or play, random order (shared/party.js partyControls). */
function partyControl(c) {
  const v = getVideo();
  if (c.op === 'next') { if (c.nowId && c.nowId === st.videoId) playNext({ ended: false }); }
  else if (c.op === 'pause') v?.pause();
  else if (c.op === 'play') v?.play().catch(() => {});
  else if (c.op === 'shuffle') { setParams({ shuffle: c.on }); st.panel?.setParams({ shuffle: c.on }); }
}

/** A change to the settings, from the panel (or a phone's random order). */
function setParams(p) {
  const duets = st.params.duets, shuffle = st.params.shuffle;
  st.params = { ...st.params, ...p };
  send({ type: M.PARAMS_SET, params: p });
  if ('party' in p) { partyHost(!!p.party).then(() => partyTick()); }
  if (p.shuffle && !shuffle) editQueue((q) => pickRandomNext(q)); // random order on: a random song next
  // duet singers turned on or off: the same lines, coloured and labelled by singer or not
  // (who sings is still worked out when off: it times the bracketed parts sung over a line)
  if ('duets' in p && !!p.duets !== !!duets && st.lines.length && !st.transcribed) {
    st.overlay?.setSchedule(scheduleOf(st.liveMode && st.shown ? st.shown : st.lines)); // redrawn now
  }
}

function refreshParty() {
  const on = !!st.params.party;
  if (!on || !st.party.running) st.party.shown = false;
  st.panel?.setParty({ on, running: st.party.running, joinUrl: st.party.joinUrl, shown: st.party.shown, host: st.party.host });
  st.overlay?.setPartyQr(st.party.shown ? st.party.joinUrl : null);
}

// every queued song's lyrics looked up ahead (the first WARM_AHEAD), one at a time, once each
const WARM_AHEAD = 10;
const warmed = new Set();
let warming = false;
async function warmQueueLyrics() {
  if (warming || !st.on) return;
  warming = true;
  try {
    for (const s of st.queue.slice(0, WARM_AHEAD)) {
      if (!s.title || warmed.has(s.id)) continue;
      warmed.add(s.id);
      await send({ type: M.LYRICS_WARM, videoId: s.id, title: s.title });
    }
  } finally {
    warming = false;
  }
  // songs queued while that ran
  if (st.queue.slice(0, WARM_AHEAD).some((s) => s.title && !warmed.has(s.id))) warmQueueLyrics();
}

function onQueue(queue) {
  st.queue = queue;
  warmQueueLyrics();
  updateQueueButton();
  queueThumbs.update(queue);
  syncStandby();
}

function updateQueueButton() {
  const id = isWatchUrl(location.href) ? getVideoId(location.href) : null;
  queueButton.update({ videoId: id, queued: !!id && isQueued(st.queue, id), first: !!id && st.queue[0]?.id === id });
}

function refreshQueue() {
  const head = st.queue[0]?.id;
  const loaded = !!head && st.standby?.id === head;
  st.panel?.setQueue(st.queue, { ready: loaded && st.standby.status().ready, instant: loaded && preState(head) === 'ready' });
}

// ---------- instant skips: the next song's start, separated ahead ----------
// Its hidden copy (Standby) plays its first L + PRE_EXTRA_SEC muted, as its own audio stream (not
// the tab's sound); the AI worker separates that between the live chunks (engine-worker.js 'pre').
// Skipping to it then starts the output with that start (prefill) and its hidden copy at L, so it
// starts at once instead of after a look-ahead countdown. All of it stays on this computer.

const PRE_EXTRA_SEC = 3; // captured beyond the look-ahead: the crossfade to the live output, and slack
const PRE_PART_SEC = 2; // per message
const PRE_TRIES = 2;
const pre = new Map(); // id → { state: 'capturing'|'separating'|'ready'|'failed', tries }
const preState = (id) => pre.get(id)?.state ?? null;

function syncPre() {
  const sb = st.standby;
  if (!sb || !aiActive() || st.advancing || !st.engine.aiLatencySeconds) return;
  const p = pre.get(sb.id);
  if ((!p || (p.state === 'retry' && p.tries < PRE_TRIES)) && sb.status().ready) capturePre(sb, p?.tries ?? 0);
  else if (p?.state === 'separating') {
    send({ type: M.PRE_STATUS, id: sb.id }).then((ok) => {
      const rec = pre.get(sb.id);
      if (ok && rec?.state === 'separating') { rec.state = 'ready'; refreshQueue(); }
    });
  }
}

async function capturePre(sb, tries) {
  const id = sb.id;
  const rec = { state: 'capturing', tries: tries + 1 };
  pre.set(id, rec);
  while (pre.size > 20) pre.delete(pre.keys().next().value);
  const got = await sb.capture(st.engine.aiLatencySeconds + PRE_EXTRA_SEC);
  if (!got) { rec.state = 'retry'; return; }
  rec.state = 'separating';
  const per = Math.round(PRE_PART_SEC * got.rate);
  const count = Math.ceil(got.left.length / per);
  for (let k = 0; k < count; k++) {
    const part = (x) => encodePcm16(x.subarray(k * per, (k + 1) * per));
    const ok = await send({ type: M.PRE_AUDIO, id, seq: k, count, rate: got.rate, l: part(got.left), r: part(got.right) });
    if (!ok) { rec.state = 'retry'; return; }
  }
}

/** Loads the next song's hidden copy near the end of this one, and looks up its lyrics once it's in. */
function syncStandby() {
  const head = st.queue[0] ?? null;
  if (st.standby && (st.standby.id !== head?.id || !aiActive() || st.standby.error)) {
    if (st.standby.error) {
      console.warn('karaoke: next song not preloaded:', st.standby.error);
      st.standbyFailed = st.standby.id;
    }
    dropStandby();
  }
  const video = getVideo();
  if (!st.standby && st.on && !st.advancing && head && head.id !== st.standbyFailed && video && wantStandby({
    nextId: head.id, currentId: st.videoId, aiRunning: aiActive(), t: video.currentTime, duration: video.duration,
  })) {
    st.standby = new Standby(getPlayer(), head.id);
    st.lookahead.setNext(st.standby);
  }
  if (head?.title && st.standby?.id === head.id && st.standby.status().ready && st.prefetch?.id !== head.id) {
    prefetchLyrics(head, st.standby.duration);
  }
  syncPre();
  refreshQueue();
}

function dropStandby() {
  if (!st.standby) return;
  st.lookahead?.setNext(null);
  st.standby.destroy();
  st.standby = null;
}

/** The next song's lyrics, looked up while this one plays (used if its page loads them the same way). */
async function prefetchLyrics(song, duration) {
  st.prefetch = { id: song.id, title: song.title, res: null };
  const res = await send({ type: M.LYRICS_AUTO, videoId: song.id, title: song.title, duration });
  if (st.prefetch?.id === song.id) st.prefetch.res = res;
}

function onSongEnded() {
  const video = getVideo();
  if (!st.on || !st.overlay || !st.queue.length || !video || isAdShowing(getPlayer())) return;
  // this video's own end (an ad that ends in the same element is a different length)
  if (!st.videoReady || st.videoInfo?.id !== st.videoId || Math.abs(video.duration - st.videoInfo.duration) > 2) return;
  playNext({ ended: true });
}

const NAV_TIMEOUT_MS = 6000;

/**
 * On to the queue's next song. When this song ended with the next one's hidden copy loaded, the
 * pipeline already holds its first seconds: they wait (held) while the page moves on, and its
 * look-ahead adopts the copy (lookahead-core.js), so it starts with no countdown.
 * @param {{ ended?: boolean }} o ended: this song played to its end (false: skipped)
 */
async function playNext({ ended = false } = {}) {
  if (st.advancing || !st.queue.length) return;
  const song = st.queue[0];
  st.advancing = true;
  st.nowSong = song;
  chrome.storage.local.set({ nowSong: song }).catch(() => {});
  try {
    st.queue = removeSong(st.queue, song.id);
    // random order: the song after this one picked now (so it can be got ready while this plays)
    editQueue((q) => (st.params.shuffle ? pickRandomNext(removeSong(q, song.id)) : removeSong(q, song.id)));
    cancelHandover();
    const sb = st.standby;
    if (sb?.id === song.id && st.lookahead && !sb.error) {
      st.standby = null;
      st.lookahead.stop({ handover: true }); // holds the pipeline, the AI stays, the copy pauses
      st.lookahead = null;
      // skipped, its start separated ahead: the output starts with that, its copy where it carries on
      // (the old video paused and the message shown first: asking takes a moment)
      const old = getVideo();
      if (old && !old.paused && !isAdShowing(getPlayer())) old.pause();
      if (old) old.style.filter = 'brightness(0.35)';
      st.overlay?.setCountdown('Next song…');
      let fedMs = null;
      if (!ended && preState(song.id) === 'ready') {
        const r = await send({ type: M.PRE_PREFILL, id: song.id });
        if (r?.ok) { sb.cue(r.startSec); fedMs = r.startSec * 1000; }
      }
      if (!ended && fedMs === null) sb.reset(); // skipped: this song's unheard end is in the pipeline, not the next's start
      st.handover = { id: song.id, copy: sb.takeOver(fedMs === null ? {} : { fedMs }) };
      holdVisibleForNext();
    } else {
      dropStandby();
    }
    st.overlay?.setCountdown('Next song…');
    const ok = await send({ type: M.QUEUE_PLAY, videoId: song.id });
    if (!(await arrivedAt(song.id, ok ? NAV_TIMEOUT_MS : 0))) {
      // YouTube's in-page navigation didn't happen: a full page load (karaoke stays on)
      await send({ type: M.QUEUE_PLAY, videoId: song.id, full: true });
    }
  } finally {
    st.advancing = false;
  }
}

async function arrivedAt(id, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (getVideoId(location.href) !== id) {
    if (Date.now() >= until) return false;
    await sleep(200);
  }
  return true;
}

/** Until the next song's look-ahead takes over: its video waits paused (ads play, silently: held). */
function holdVisibleForNext() {
  const video = getVideo();
  if (!st.handover || !video) return;
  if (!video.paused && !isAdShowing(getPlayer())) video.pause();
  video.style.filter = 'brightness(0.35)';
}

/** The handover can't complete (another video, Classic, karaoke off): let the pipeline go. */
function cancelHandover() {
  const h = st.handover;
  if (!h) return;
  st.handover = null;
  h.copy.iframe?.remove();
  send({ type: M.AUDIO_CONTROL, op: 'hold', value: false });
  if (!st.lookahead) send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'classic' });
  const video = getVideo();
  if (video) {
    video.muted = false;
    video.style.filter = '';
  }
  st.overlay?.setCountdown(null);
}

chrome.storage.local.get('band').then(({ band }) => { st.band = !!band; });
send({ type: M.STATE_GET }).then((s) => {
  if (!s) return;
  st.params = { ...M.DEFAULT_PARAMS, ...s.params };
  if (s.status) onAudioStatus(s.status);
  if (s.on) setOn(true);
});

function setOn(on) {
  st.on = on;
  if (on) { onNavigate(); warmQueueLyrics(); }
  else unmount();
}

function onNavigate() {
  if (!st.on) return;
  const isWatch = isWatchUrl(location.href);
  send({ type: M.PAGE_WATCH, isWatch });
  if (!isWatch) { unmount(); return; }
  if (!mount()) { setTimeout(onNavigate, 500); return; }
  const id = getVideoId(location.href);
  if (id !== st.videoId) {
    if (st.handover && st.handover.id !== id) cancelHandover();
    if (!st.handover) st.overlay?.setCountdown(null); // "Next song…" (a handover clears it as it starts)
    stopLookahead();
    releaseAiWait();
    st.fallbackReason = null;
    loadLyrics(id);
  }
}

// ---------- audio status, AI engine and look-ahead ----------

function onAudioStatus(msg) {
  st.audio = { latencySeconds: msg.latencySeconds || 0, mono: msg.mono, micError: msg.micError, error: msg.error,
    micLatencyMs: msg.micLatencyMs ?? null,
    micDevices: msg.micDevices ?? null, micDeviceInUse: msg.micDeviceInUse ?? null, micPending: !!msg.micPending };
  st.asr = { state: msg.asrState ?? null, progress: msg.asrProgress ?? null, failReason: msg.asrFailReason ?? null };
  const alState = msg.alState ?? null;
  if (alState !== st.al?.state) aiEvents.add(videoNow(), 'model', alState);
  st.al = { state: alState, progress: msg.alProgress ?? null, failReason: msg.alFailReason ?? null };
  // voice prints (a duet's singers): when the model loads or fails, for the sync report
  if ((msg.prState ?? null) !== st.prState) { st.prState = msg.prState ?? null; aiEvents.add(videoNow(), 'prints', st.prState); }
  const before = st.engine;
  st.engine = {
    engine: msg.engine || 'classic', engineState: msg.engineState ?? null, progress: msg.progress ?? null,
    failReason: msg.failReason ?? null, failDetail: msg.failDetail ?? null,
    aiLatencySeconds: msg.aiLatencySeconds ?? null,
  };
  // the AI started over (a new look-ahead, or it failed): the songs' starts it had separated are gone
  if (before.engineState === 'ready' && (st.engine.engineState !== 'ready'
    || Math.abs((st.engine.aiLatencySeconds ?? 0) - (before.aiLatencySeconds ?? 0)) > 0.05)) {
    pre.clear();
    refreshQueue();
  }
  if (st.engine.engineState === 'failed') {
    cancelHandover();
    stopLookahead();
    releaseAiWait();
  }
  refreshStatus();
  updateAiFlow();
}

const wantAi = () => st.params.engine === 'ai';

/** Decides what the visible video should do while the AI loads, and starts look-ahead when it's ready. */
function updateAiFlow() {
  if (!st.on || !st.overlay || !wantAi() || st.fallbackReason || st.lookahead) return;
  const { engineState, progress, aiLatencySeconds } = st.engine;
  const clear = st.videoReady && !isAdShowing(getPlayer());
  if (engineState === 'loading' && progress?.phase === 'init' && clear) holdForAi();
  if (engineState === 'ready' && aiLatencySeconds && clear) startLookahead();
}

/** The AI is warming up: wait behind "Starting AI…" instead of switching mid-line. */
function holdForAi() {
  const video = getVideo();
  if (st.waitingForAi || !video) return;
  st.waitingForAi = true;
  video.pause();
  video.style.filter = 'brightness(0.35)';
  st.overlay.setCountdown('Starting AI…');
}

function releaseAiWait() {
  if (!st.waitingForAi) return;
  st.waitingForAi = false;
  const video = getVideo();
  if (video) {
    video.style.filter = '';
    video.play().catch(() => {});
  }
  st.overlay?.setCountdown(null);
}

function startLookahead() {
  const player = getPlayer();
  const video = getVideo();
  if (!player || !video || !st.videoId) return;
  st.waitingForAi = false; // priming takes over the paused video
  send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'ai' });
  // the queue's handover: this song's hidden copy is loaded and its start maybe already in the pipeline
  const adopt = st.handover?.id === st.videoId ? st.handover.copy : null;
  st.handover = null;
  st.lookahead = new Lookahead(player, video, st.videoId, {
    send,
    // the sync report's timeline: jumps and look-ahead phases; after a jump, the first outputs
    // used and dropped are listed again (they're capped)
    onPhase: ({ kind, phase, hiddenT, hiddenPaused, seekTo }) => {
      if (kind === 'seeked') { st.emisCount = 0; st.emisDropped = 0; aiEvents.add(videoNow(), 'seek', seekTo); }
      aiEvents.add(videoNow(), 'phase', phase, hiddenT, hiddenPaused ? 'paused' : 'playing');
    },
    onCountdown: ({ seconds, waiting }) => {
      st.overlay?.setCountdown(
        waiting === 'ad' ? 'Waiting for an ad to finish…'
          : seconds ? `Getting the backing track ready… ${seconds}` : null);
    },
    onFallback: (reason) => {
      st.fallbackReason = reason;
      st.lookahead = null;
      send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'classic' });
      st.overlay?.setCountdown(null);
      dropStandby();
      refreshStatus();
    },
  }, { adopt });
  st.lookahead.start(st.engine.aiLatencySeconds);
  syncStandby();
  if (st.found && !st.found.hasLines) enterTranscription(); // no lyrics, and now the AI can listen
  if (st.transcribed) send({ type: M.AUDIO_CONTROL, op: 'language', value: null });
  else if (st.lines.length) send({ type: M.AUDIO_CONTROL, op: 'language', value: languageHint(st.lines) });
  sendAnalysisWanted();
  refreshStatus();
}

/** AI timing replaces Whisper when on (both on the GPU next to the vocal remover would be too much). */
function sendAnalysisWanted() {
  const has = st.lines.length > 0, mode = !!st.transcribed;
  send({ type: M.AUDIO_CONTROL, op: 'aitiming', value: (has && !!st.params.aiTiming) || mode });
  send({ type: M.AUDIO_CONTROL, op: 'transcribe', value: (has && !!st.params.autoSync && !st.params.aiTiming) || mode });
  send({ type: M.AUDIO_CONTROL, op: 'asrlyrics', value: mode });
  // a duet whose lyrics don't say who sings: voice prints tell its singers apart (updateVoices)
  send({ type: M.AUDIO_CONTROL, op: 'voices', value: has && st.voices !== null && !st.marked });
}

function stopLookahead() {
  dropStandby();
  if (!st.lookahead) return;
  st.lookahead.stop();
  st.lookahead = null;
  st.overlay?.setCountdown(null);
  // without look-ahead the AI's delay would be heard: zero-delay Classic until it restarts
  send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'classic' });
}

const aiActive = () => !!st.lookahead?.active;

// ---------- auto-sync ----------

// A song start separated ahead (an instant skip from the queue) is heard before that song's lyrics
// are loaded, and placed by its time in the song: kept for it, and given to its auto-sync and
// timing model once they exist. Else the AI never heard the first lines (APT.: not timed, and the
// lyrics waited 13 s).
const preHeard = { id: null, vocal: [], emis: [] };

function keepPreHeard(msg, kind) {
  if (preHeard.id !== msg.songId) Object.assign(preHeard, { id: msg.songId, vocal: [], emis: [] });
  preHeard[kind].push(msg);
  givePreHeard();
}

function givePreHeard() {
  if (!preHeard.id || preHeard.id !== st.videoId) return;
  if (st.autoSync && preHeard.vocal.length) {
    for (const msg of preHeard.vocal.splice(0)) {
      const frames = vocalFrames(msg, (i) => msg.contentT0 + i * msg.frameSec);
      st.autoSync.add(frames);
      if (msg.pitch) pitch.add(frames);
    }
  }
  if (st.live && preHeard.emis.length) {
    for (const msg of preHeard.emis.splice(0)) {
      if (st.emisCount++ < 5) aiEvents.add(videoNow(), 'emis', msg.contentT0, msg.contentT0 + msg.T * msg.frameSec, 'ahead');
      const emissions = { t0: msg.contentT0, frameSec: msg.frameSec, T: msg.T, V: msg.V, data: msg.data };
      st.live.addEmissions(emissions);
      st.liveAlt?.addEmissions(emissions);
    }
    runLiveTiming();
  }
}

/** A loudness message's frames, each at the video time `at(i)` gives (skipped where that's null). */
function vocalFrames(msg, at) {
  const frames = [];
  for (let i = 0; i < msg.values.length; i++) {
    const t = at(i);
    if (t !== null) {
      const hz = msg.pitch?.[i] || 0;
      frames.push({ t, v: msg.values[i], hz, dip: msg.dip?.[i] ?? (hz > 0 ? 0 : 1), tone: hz > 0 && msg.tone ? msg.tone.slice(i * 12, i * 12 + 12) : null,
        lift: hz > 0 && msg.lift ? msg.lift[i] : null, shr: hz > 0 && msg.shr ? msg.shr[i] : null });
    }
  }
  return frames;
}

function onVocalActivity(msg) {
  if (msg.contentT0 != null) { keepPreHeard(msg, 'vocal'); return; }
  if (!st.autoSync || !aiActive()) return;
  const frames = vocalFrames(msg, (i) => st.lookahead.contentTimeAt(msg.epochMs + i * msg.frameSec * 1000));
  st.autoSync.add(frames);
  if (msg.pitch) pitch.add(frames);
}

const PRINT_SEC = 2; // each voice print's window (audio/voice-worker.js)

/** Voice prints of the separated vocals, placed in video time (a window across a seek is dropped). */
function onVoicePrints(msg) {
  if (!st.voices || !aiActive()) return;
  const ws = [];
  for (const w of msg.windows) {
    const t1 = st.lookahead.contentTimeAt(msg.epochMs + w.t * 1000);
    const t2 = st.lookahead.contentTimeAt(msg.epochMs + (w.t + PRINT_SEC) * 1000);
    if (t1 !== null && t2 !== null && Math.abs(t2 - t1 - PRINT_SEC) < 0.3) ws.push({ t: t1, emb: w.emb });
  }
  if (!st.printsHeard++) aiEvents.add(videoNow(), 'prints', 'first', ws.length);
  prints.add(ws);
}

/** Each line's span in video time, as shown (AI-timed) or where the lyrics shift puts it. */
function lineSpans() {
  const manual = st.offset || 0;
  const shift = (st.params.autoSync ? st.autoOffset ?? 0 : 0) + manual;
  return st.lines.map((l, i) => {
    const s = st.liveMode ? st.shown?.[i] : null;
    return s ? [s.start + manual, s.end + manual] : [l.start + shift, l.end + shift];
  });
}

/**
 * A duet whose lyrics don't say who sings: each line's voice (lower or higher) from the pitch of
 * its singing, heard ~15 s ahead. A line being sung keeps its colour (assignVoices).
 */
function updateVoices() {
  if (!st.voices || !st.lines.length) return;
  const now = getVideo()?.currentTime ?? 0;
  const spans = lineSpans();
  const feats = spans.map(([a, b]) => heardLine(pitch, prints, a, b));
  const v = voicesFromLines(feats, { bracket: st.lines.map((l) => bracketRanges(l.text).length > 0) });
  st.voices = feats.map((f, i) => (f ? { f0: f.f0, dip: f.dip, pitched: f.pitched, tone: v.tone[i], lift: f.lift, shr: f.shr, print: v.print[i] } : null));
  st.voiceCentres = v.centres;
  if (st.marked) return; // the lyrics say who sings: pitch only times their bracketed parts
  // a line keeps its voice from when it appears (its label and colour mustn't change on screen)
  // (from the lines as the screen shows them, when timed; else where the lyrics shift puts them)
  const manual = st.offset || 0;
  const shownFrom = st.liveMode && st.shown
    ? new Map([...showTimes(st.shown)].map(([i, t]) => [i, t + manual]))
    : showTimes(st.lines.map((l, i) => ({ ...l, start: spans[i][0], end: spans[i][1], words: undefined })));
  const guard = spans.map(([a, b], i) => [Math.min(a, (shownFrom.get(i) ?? a) + VOICE_SHOWN_LEAD), b]);
  const labels = assignVoices({ current: st.lines.map((l) => l.singer ?? null), voice: v.voice, spans: guard, now });
  let changed = false;
  st.lines.forEach((l, i) => {
    if ((l.singer ?? null) !== labels[i]) changed = true;
    if (labels[i]) l.singer = labels[i]; else delete l.singer;
    // AI-timed lyrics show copies of the lines (kept as they are once a line begins): theirs too
    const shown = st.liveMode ? st.shown?.[i] : null;
    if (shown && labels[i]) shown.singer = labels[i];
  });
  // the "男：" labels come with the schedule: a voice decided as its line appears shows at once
  if (changed && st.overlay && !st.transcribed) st.overlay.updateSchedule(scheduleOf(st.liveMode && st.shown ? st.shown : st.lines));
}

/** The lines' schedule; with duet singers off (the default) no line is coloured or labelled. */
const scheduleOf = (lines) => buildSchedule(lines, { singers: !!st.params.duets });

const LOW_VOICE = new Set(['male', 'voice1', 'low']), HIGH_VOICE = new Set(['female', 'voice2', 'high']);

/**
 * Where the other singer is heard around line i (video time), for the timing model to find the
 * line's bracketed part there; null until the two voices and this line's are known.
 */
function voiceRunsFor(i, from, to) {
  const c = st.voiceCentres, s = st.lines[i]?.singer;
  if (!c || !s) return null;
  const own = LOW_VOICE.has(s) ? c.low : HIGH_VOICE.has(s) ? c.high : null;
  if (own === null) return null;
  return otherVoiceRuns(pitch, from, to, { own, other: own === c.low ? c.high : c.low });
}

/** A transcription of what the singer sang in one chunk: match it to the lyrics, anchor the sync. */
function onTranscript(msg) {
  if (st.transcribed && aiActive()) { onTranscribedChunk(msg); return; }
  if (!st.autoSync || !aiActive() || !st.lines.length) return;
  // the sung part of the chunk (anchoring on the whole chunk's middle would be seconds off)
  const from = msg.spanFrom ?? 0, to = msg.spanTo ?? msg.durationSec;
  const t1 = st.lookahead.contentTimeAt(msg.epochMs + from * 1000);
  const t2 = st.lookahead.contentTimeAt(msg.epochMs + to * 1000);
  if (t1 === null || t2 === null) return;
  const span = to - from;
  if (t2 - t1 < 0.5 * span || t2 - t1 > 2 * span) return; // straddles a seek or pause: time unknown
  const videoMid = (t1 + t2) / 2;
  const hintD = st.autoSync.region ?? st.autoOffset;
  const m = matchTranscript(msg.text, st.lines, { hintD, videoMid });
  st.transcripts.push({ t: t1, text: msg.text, match: m ? [m.from, m.to] : null });
  if (st.transcripts.length > 40) st.transcripts.shift();
  if (m) {
    st.matchedLines += m.to - m.from + 1;
    st.autoSync.addAnchor({ d: videoMid - (m.albumStart + m.albumEnd) / 2 });
  }
  refreshStatus();
}

/** One timeline entry for the sync report (every 2 s while the AI look-ahead runs). */
function recordHistory(r) {
  const video = getVideo();
  if (!video || !st.lookahead) return;
  const hiddenNow = st.lookahead.contentTimeAt(Date.now());
  const auto = st.params.autoSync ? st.autoOffset : null;
  st.history.push({
    t: video.currentTime, shift: auto === null && !st.offset ? null : (auto ?? 0) + (st.offset || 0),
    lag: hiddenNow === null ? null : hiddenNow - video.currentTime, rate: video.playbackRate,
    state: r?.state ?? 'off', region: r?.region ?? null, underruns: st.engine.underruns ?? null,
  });
  if (st.history.length > 300) st.history.shift();
}

// ---------- lyrics timed from the singing (experimental) ----------

let hanTable = null;
/** Cantonese reading of a Chinese character, for the aligner (null if unknown). */
async function hanReading() {
  if (!hanTable) {
    hanTable = fetch(chrome.runtime.getURL('src/lyrics/align/han-jyutping.json')).then((r) => r.json())
      .then(async (t) => {
        // spelled as the aligner hears them (cantonese.js: without this, Mandarin was heard better
        // than Cantonese even in Cantonese songs)
        for (const ch of Object.keys(t)) t[ch] = cantoneseLetters(t[ch]);
        // Simplified forms read like their Traditional ones (the table is keyed by Traditional)
        const { foldHanzi } = await import('../lyrics/hanzi-fold.js');
        for (const ch of Object.keys(t)) { const f = foldHanzi(ch); if (!(f in t)) t[f] = t[ch]; }
        return t;
      })
      .catch(() => ({}));
  }
  const t = await hanTable;
  return (ch) => t[ch] || null;
}

const tables = {};
/** A reading table shipped with the extension (Mandarin pinyin, Japanese kanji readings). */
function readingTable(name) {
  tables[name] ??= fetch(chrome.runtime.getURL(`src/lyrics/align/han-${name}.json`)).then((r) => r.json()).catch(() => ({}));
  return tables[name];
}

/**
 * The timing model for these lyrics, by their script: Japanese (kana: kanji read in context),
 * Chinese (Cantonese or Mandarin: both are tried, and the one heard better kept), or other.
 * @returns {Promise<{ live: LiveTiming, alt: LiveTiming|null, reading: string, altReading: string|null }>}
 */
async function timingFor(lines, { duet = false } = {}) {
  const o = { overlapBrackets: duet }; // a duet's bracketed parts may be sung over the main line
  const text = lines.map((l) => l.text).join('');
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) {
    return { live: new LiveTiming(lines, { ...o, ja: await readingTable('japanese') }), alt: null, reading: 'japanese', altReading: null };
  }
  const cantonese = await hanReading();
  // numbers in a line that doesn't show its language are read in the song's (Spanish, French…)
  if (!/\p{Script=Han}/u.test(text)) return { live: new LiveTiming(lines, { ...o, han: cantonese, lang: latinLanguage(text) }), alt: null, reading: 'latin', altReading: null };
  const pinyin = await readingTable('pinyin');
  const mandarin = (ch) => pinyin[ch] || null;
  const { hanziForms } = await import('../lyrics/hanzi-fold.js');
  const f = hanziForms(text);
  // a starting guess: Simplified text is usually Mandarin, Traditional Cantonese (Hong Kong)
  const first = f.simplified > f.traditional ? ['mandarin', mandarin, 'cantonese', cantonese] : ['cantonese', cantonese, 'mandarin', mandarin];
  return {
    live: new LiveTiming(lines, { ...o, han: first[1] }), reading: first[0],
    alt: new LiveTiming(lines, { ...o, han: first[3] }), altReading: first[2],
  };
}

/** Runs the other reading alongside; keeps whichever is heard better once both have been heard. */
function raceReadings(hint) {
  if (!st.liveAlt) return;
  st.liveAlt.run({ hintD: hint, range: songRange() });
  const pick = betterReading(st.live.score, st.liveAlt.score, { primaryTimed: st.live.timed.size, altTimed: st.liveAlt.timed.size });
  if (pick) {
    const mean = (x) => (x.n ? x.sum / x.n : null);
    aiEvents.add(videoNow(), 'race', pick === 'alt' ? st.liveAltReading : st.liveReading,
      mean(st.live.score), st.live.score.n, mean(st.liveAlt.score), st.liveAlt.score.n);
  }
  if (pick === 'alt') {
    st.live = st.liveAlt;
    st.liveReading = st.liveAltReading;
    st.shown = null;
    st.liveMode = false; // its schedule is rebuilt from the new reading's timing
  }
  if (pick) { st.liveAlt = null; st.liveAltReading = null; }
}

/** The timing model's letter probabilities for one chunk: placed in video time. */
function onEmissions(msg) {
  if (msg.contentT0 != null) { keepPreHeard(msg, 'emis'); return; }
  if (!aiActive()) return;
  const dur = msg.T * msg.frameSec;
  const t1 = st.lookahead.contentTimeAt(msg.epochMs);
  const t2 = st.lookahead.contentTimeAt(msg.epochMs + dur * 1000);
  if (!st.live) { // the timing model for these lyrics isn't built yet (reading tables loading)
    if (st.emisDropped++ < 5) aiEvents.add(videoNow(), 'drop', t1, t2, 'no model');
    return;
  }
  if (t1 === null || t2 === null || t2 - t1 < 0.5 * dur || t2 - t1 > 2 * dur) { // seek/pause inside
    if (st.emisDropped++ < 5) aiEvents.add(videoNow(), 'drop', t1, t2);
    return;
  }
  if (st.emisCount++ < 5) aiEvents.add(videoNow(), 'emis', t1, t2);
  const emissions = { t0: t1, frameSec: msg.frameSec, T: msg.T, V: msg.V, data: msg.data };
  st.live.addEmissions(emissions);
  st.liveAlt?.addEmissions(emissions);
  // new singing heard: time it now rather than at the next 2 s tick (Hong Kong: the second line's
  // singing arrived 0.5 s before the first line began, and was timed 1.6 s later, too late for it)
  runLiveTiming();
}

// ---------- lyrics from transcription ----------

/** Video time of a chunk's sung span, or null if it straddles a seek or pause. */
function sungSpan(msg) {
  const from = msg.spanFrom ?? 0, to = msg.spanTo ?? msg.durationSec;
  const t1 = st.lookahead.contentTimeAt(msg.epochMs + from * 1000);
  const t2 = st.lookahead.contentTimeAt(msg.epochMs + to * 1000);
  if (t1 === null || t2 === null) return null;
  const span = to - from;
  return t2 - t1 < 0.5 * span || t2 - t1 > 2 * span ? null : [t1, t2];
}

/** A transcribed chunk in transcription mode: its text becomes lines, timed by the timing model. */
function onTranscribedChunk(msg) {
  const span = sungSpan(msg);
  if (!span) return;
  const added = st.transcribed.add({ t1: span[0], t2: span[1], text: msg.text });
  if (!added.length) return;
  const lines = st.transcribed.lines;
  const appended = added.every((l, k) => lines[lines.length - added.length + k] === l);
  if (!appended && st.shown) { // inserted before others (an earlier stretch, after a seek): new indexes
    const before = st.lines === lines && st.live ? st.live.lines : null;
    st.shown = before ? lines.map((l) => st.shown[before.indexOf(l)]) : null;
  }
  st.lines = lines;
  if (st.live) {
    if (appended) st.live.appendLines(added);
    else st.live.insertLines(lines);
  }
  // the overlay keys what's on screen by line index: a full reset only when indexes moved
  if (st.liveMode) updateLiveSchedule({ reset: !appended });
  else if (appended && st.transcribedShown) st.overlay.updateSchedule(scheduleOf(st.lines));
  else st.overlay.setSchedule(scheduleOf(st.lines));
  st.transcribedShown = true;
  refreshStatus();
}

/** Shows what's sung instead of lyrics (none found, or the user chose to). */
const aiDown = () => st.engine.engineState === 'failed' || !!st.fallbackReason;
const canTranscribe = () => wantAi() && !aiDown(); // the AI remover supplies the vocals

async function enterTranscription() {
  if (st.transcribed || !canTranscribe()) return;
  const token = st.loadToken;
  if (st.found) Object.assign(st.found, { offset: st.offset, autoOffset: st.autoOffset }); // to go back to
  st.offset = 0; // the lines are in video time: a nudge made for the lyrics doesn't apply
  st.panel.setOffset(0);
  st.transcribed = new TranscribedLyrics();
  st.transcribedShown = false;
  st.mismatch = false;
  st.lines = st.transcribed.lines;
  st.live = null;
  st.liveAlt = null;
  st.liveMode = false;
  st.shown = null;
  st.transcripts = [];
  st.history = [];
  st.overlay.setSchedule(null);
  st.autoSync = new AutoSync([]); // only for the vocal loudness (syllables end at pauses)
  st.autoOffset = 0; // the lines are in video time
  st.autoFromSave = false;
  st.autoState = null;
  st.lyricsSource = 'transcription';
  st.lyrics = { mayNotMatch: false, noLyrics: !st.found?.hasLines, trackLabel: 'transcribed (may contain mistakes)', searching: false };
  send({ type: M.AUDIO_CONTROL, op: 'language', value: null }); // Whisper detects it
  sendAnalysisWanted();
  refreshStatus();
  const han = await hanReading();
  if (token !== st.loadToken || !st.transcribed) return;
  st.live = new LiveTiming(st.transcribed.lines, { han, inPlace: true });
  st.live.shifts = [0, 0, 0]; // video time: the shift is known
}

/** Back to the lyrics found for this video. */
function leaveTranscription() {
  if (!st.transcribed || !st.found) return;
  st.mismatchDismissed = true; // don't offer it again for this video
  const { res, mayNotMatch, offset, autoOffset } = st.found;
  // the sync reached before switching (it may be newer than what was saved when the video loaded)
  applyLyrics({ ...res, autoOffset: autoOffset ?? res?.autoOffset ?? null }, mayNotMatch);
  st.offset = offset || 0;
  st.panel.setOffset(st.offset);
}

/** Every 2 s: time the newest stretch of singing, and show what has been timed. */
const aiTimingOn = () => !!(st.params.aiTiming || st.transcribed);

/** Lines auto-sync (one per set of lyrics) has been given an anchor for, by either reading. */
const anchoredLines = new WeakMap();

/** Shifts at which this video can hold the lyrics' song (null for transcribed lyrics). */
function songRange() {
  return st.transcribed ? null : plausibleShifts(st.videoInfo?.duration, st.track?.duration);
}

function runLiveTiming() {
  if (!st.live || !aiTimingOn() || !aiActive()) return;
  // a starting guess for where the song is: auto-sync's, or the offset saved from an earlier play
  // (Better Now opens with its chorus, which comes back later: with no guess it isn't timed)
  const hint = st.transcribed ? 0 : st.autoSync?.region ?? st.autoOffset ?? st.loudGuess;
  const done = st.live.run({ hintD: hint, range: songRange() });
  // first timed: on its own, or placed where the other lines put it ('placed')
  for (const [i, t] of st.live.timed) aiEvents.once(`timed:${i}`, videoNow(), 'timed', i, ...(t.placed ? ['placed'] : []));
  // exact shifts for auto-sync, so lines not timed yet use the right one
  // one anchor per line: a line timed again from another window isn't a second line agreeing
  // (十分．愛: one line counted twice confirmed an 8 s wrong region by itself)
  if (!st.transcribed && st.autoSync) {
    const anchored = anchoredLines.get(st.autoSync) ?? new Set();
    anchoredLines.set(st.autoSync, anchored);
    for (const i of done) {
      if (anchored.has(i)) continue;
      anchored.add(i);
      st.autoSync.addAnchor({ d: st.live.timed.get(i).start - st.lines[i].start });
    }
  }
  raceReadings(hint); // after the anchors: it may swap st.live
  updateLiveSchedule();
}

/**
 * The manual offset over lyrics timed from the singing: a fine-tune made at about the shift the AI
 * hears, not one made for other timing (an old nudge would move the timed lines by itself).
 */
function liveOffset() {
  if (st.transcribed) return st.offset || 0;
  return manualOffsetFor(st.offset, st.offsetBase, st.live?.shift ?? st.live?.shifts.at(-1) ?? null);
}

function updateLiveSchedule({ reset = false } = {}) {
  if (!st.overlay || !st.lines.length) return;
  const use = !!(st.live && aiTimingOn() && st.live.timed.size);
  if (use) {
    // lines not timed yet sit where the timed ones put the song (then auto-sync, if on)
    // (the timed lines' shift counts once two lines agree; until then auto-sync's, then the latest line's)
    const shift = st.transcribed ? 0 // transcribed lines are in video time already
      : st.live.shift ?? (st.params.autoSync ? st.autoOffset : null) ?? st.live.shifts.at(-1) ?? 0;
    // a line already being sung keeps the timing it started with (no jumps mid-line)
    const video = getVideo();
    const now = video ? video.currentTime - liveOffset() : -Infinity;
    const level = st.autoSync ? (t) => st.autoSync.level(t) : null; // syllables end at pauses
    st.shown = displayLines(st.lines, st.live.timed, shift, { shown: st.shown, now, level });
    aiEvents.once('show', video?.currentTime ?? null, 'show');
    if (reset) st.overlay.setSchedule(scheduleOf(st.shown));
    else st.overlay.updateSchedule(scheduleOf(st.shown));
  } else if (st.liveMode) {
    st.overlay.updateSchedule(scheduleOf(st.lines)); // back to album time
  }
  if (!use) st.shown = null;
  st.liveMode = use;
}

function runAutoSync() {
  syncStandby();
  updateVoices();
  runLiveTiming();
  if (st.transcribed) { // video time already: nothing to sync
    if (aiActive()) recordHistory(null);
    refreshStatus();
    return;
  }
  if (!st.autoSync || !st.params.autoSync || !aiActive()) {
    if (aiActive()) recordHistory(null);
    refreshStatus();
    return;
  }
  let r = st.autoSync.estimate();
  // AI timing (lines timed from the singing) is far more precise than loudness: its shift wins.
  // With AI timing on, loudness only guesses where the song is, for the AI to start from; it
  // doesn't move the lyrics (Better Now's lyric file fooled it by 6 s, and Gee's once jumped two
  // lines). Only if the AI has heard 30 s of singing without placing the song does it
  // (syncEstimate), and then only a lock, once the AI has timed a line.
  const aiOn = !!(st.params.aiTiming && st.live);
  const aiShift = aiOn ? st.live.shift : null;
  // the lyrics don't seem to match: plenty of singing heard and the AI couldn't place them
  if (aiOn && !st.mismatch && !st.mismatchDismissed && st.live.heardSec >= MISMATCH_SEC &&
    st.live.alignableShare >= 0.5 && // Cyrillic, Thai…: it can't time them, which says nothing about a match
    aiShift === null && st.live.timed.size < 2) st.mismatch = true;
  // (a guess on lyrics without breaks still gives the AI a place to start)
  st.loudGuess = r.state === 'locked' || r.state === 'tentative' ? r.offset : null;
  r = syncEstimate(r, {
    aiOn, aiShift, aiHeardSec: aiOn ? st.live.heardSec : 0, aiTimed: aiOn ? st.live.timed.size : 0,
    aiLastShift: aiOn ? st.live.shifts.at(-1) ?? null : null,
  });
  // a saved shift loudness found gives way once the AI times a line: that line's shift is used
  if (st.autoFromSave && aiOn && !savedOffsetHolds(st.savedAutoBy, st.live.timed.size)) {
    st.autoOffset = null;
    st.autoFromSave = false;
  }
  st.autoState = r.state;
  st.autoHeard = r.heardSec;
  // a tentative guess never replaces a saved or locked offset
  const usable = r.state === 'locked' || (r.state === 'tentative' && st.autoOffset === null);
  if (r.offset !== null && usable && (st.autoOffset === null || Math.abs(r.offset - st.autoOffset) >= 0.1)) {
    st.autoOffset = r.offset;
    st.autoFromSave = false;
    if (r.state === 'locked') {
      const videoId = st.videoId;
      send({ type: M.AUTO_OFFSET_SET, videoId, autoOffset: r.offset, by: aiShift !== null ? 'ai' : 'loudness' }).then((res) => {
        if (res && videoId === st.videoId && res.offset !== st.offset) {
          st.offset = res.offset;
          st.panel?.setOffset(st.offset);
        }
      });
    }
  }
  recordHistory(r);
  refreshStatus();
}

// ---------- page UI ----------

function mount() {
  if (st.overlay) return true;
  const player = getPlayer();
  if (!player) return false;
  st.overlay = new Overlay(player);
  st.overlay.setBand(st.band);
  st.panel = new Panel(player, {
    onParams: setParams,
    onOffset(d) {
      st.offset = d === 'reset' ? 0 : Math.round((st.offset + d) * 10) / 10;
      st.panel.setOffset(st.offset);
      if (st.transcribed) return; // a nudge for transcribed lines isn't saved for this video's lyrics
      // the auto-sync shift this fine-tune is relative to (it's dropped if auto-sync later moves)
      const base = st.params.autoSync ? st.autoOffset : null;
      st.offsetBase = base;
      send({ type: M.OFFSET_SET, videoId: st.videoId, offset: st.offset, base });
    },
    async onSearch(query) {
      st.panel.showResults(await send({ type: M.LYRICS_SEARCH, query }) || []);
    },
    async onChoose(id) {
      const res = await send({ type: M.LYRICS_CHOOSE, videoId: st.videoId, id });
      if (res) applyLyrics({ ...res, autoOffset: null }, false);
    },
    onBand(on) {
      st.band = on;
      st.overlay.setBand(on);
      chrome.storage.local.set({ band: on });
    },
    onOpenSetup() {
      send({ type: M.OPEN_SETUP });
    },
    onEngine(engine) {
      st.params = { ...st.params, engine };
      send({ type: M.PARAMS_SET, params: { engine } });
      if (engine === 'classic') {
        cancelHandover();
        stopLookahead();
        releaseAiWait();
        send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'classic' });
      } else {
        st.fallbackReason = null;
        if (st.engine.engineState === 'ready') updateAiFlow();
        else send({ type: M.AUDIO_CONTROL, op: 'engine', value: 'ai' }); // loads it
      }
      refreshStatus();
    },
    async onCopyReport() {
      const report = buildSyncReport({
        video: st.videoInfo, track: st.track, source: st.lyricsSource, lines: st.lines, sync: st.autoSync,
        estimate: st.transcribed ? null : st.autoSync?.estimate() ?? null, autoOffset: st.autoOffset, savedAutoOffset: st.savedAutoOffset,
        manualOffset: st.offset, latencySeconds: st.engine.aiLatencySeconds, transcripts: st.transcripts,
        history: st.history, live: st.live, shown: st.liveMode ? st.shown : null, reading: st.liveReading,
        events: aiEvents.list(), voices: st.voices,
        at: getVideo()?.currentTime ?? null,
      });
      const text = JSON.stringify(report);
      try {
        await navigator.clipboard.writeText(text);
        st.panel.setReportNote(`Copied (${Math.round(text.length / 1024)} KB) — paste it to Claude`);
      } catch {
        st.panel.showReportText(text); // clipboard blocked: show it for manual copying
      }
    },
    onAutoSync(enabled) {
      st.params = { ...st.params, autoSync: enabled };
      sendAnalysisWanted();
      send({ type: M.PARAMS_SET, params: { autoSync: enabled } });
      refreshStatus();
    },
    onTranscription(on) {
      if (on) enterTranscription(); else leaveTranscription();
    },
    onDismissMismatch() {
      st.mismatch = false;
      st.mismatchDismissed = true;
      refreshStatus();
    },
    onNext() {
      playNext({ ended: false });
    },
    onQueueMove(id, delta) {
      editQueue((q) => moveSong(q, id, delta));
    },
    onQueueRemove(id) {
      editQueue((q) => removeSong(q, id));
    },
    onQueueTop(id) {
      editQueue((q) => playNextSong(q, { id }));
    },
    onPartyShow() {
      st.party.shown = !st.party.shown;
      refreshParty();
    },
    onAiTiming(enabled) {
      st.params = { ...st.params, aiTiming: enabled };
      sendAnalysisWanted();
      send({ type: M.PARAMS_SET, params: { aiTiming: enabled } });
      updateLiveSchedule();
      refreshStatus();
    },
  });
  st.panel.setParams(st.params);
  st.panel.setBand(st.band);
  st.panel.setOffset(st.offset);
  refreshStatus();
  refreshQueue();
  refreshParty();
  if (st.params.party) partyHost(true); // left on: back with the karaoke
  st.raf = requestAnimationFrame(tick);
  st.syncTimer = setInterval(runAutoSync, AUTOSYNC_EVERY_MS);
  st.voiceTimer = setInterval(updateVoices, VOICES_EVERY_MS);
  return true;
}

function unmount() {
  cancelHandover();
  stopLookahead();
  releaseAiWait();
  cancelAnimationFrame(st.raf);
  clearInterval(st.syncTimer);
  clearInterval(st.voiceTimer);
  st.overlay?.destroy();
  st.panel?.destroy();
  st.overlay = st.panel = null;
  st.videoId = null;
  st.videoReady = false;
  st.lastTitle = '';
  st.autoSync = null;
  st.loadToken++;
  st.transcribed = null;
  st.found = null;
  st.mismatch = false;
  st.mismatchDismissed = false;
}

function tick() {
  st.raf = requestAnimationFrame(tick);
  const video = getVideo();
  const player = getPlayer();
  const show = !!video && !isAdShowing(player);
  if (st.handover) holdVisibleForNext();
  st.overlay.setVisible(show);
  if (!show) return;
  if (st.liveMode) { st.overlay.render(video.currentTime - liveOffset()); return; } // video-time schedule
  // lines wait (nothing shown), but the overlay stays: it carries the "backing track ready" notice
  if (waitingForSync()) { st.overlay.render(-Infinity); return; }
  const auto = st.params.autoSync ? st.autoOffset : null;
  st.overlay.render(lyricTime(video.currentTime, auto, st.offset));
}

/**
 * Auto-sync hasn't placed the song yet (no saved, found or manual offset): the lyric site's own
 * timing is often many seconds off for a music video (rockstar's has a 12.7 s intro), so the lyrics
 * wait rather than sweep through the intro. The look-ahead hears the singing ~11 s early, so an
 * estimate usually comes before the first line; after 40 s heard without one, they show anyway.
 */
function waitingForSync() {
  if (!(st.params.autoSync && aiActive() && st.autoSync && st.autoOffset === null && !st.offset)) return false;
  const aiOn = !!(st.params.aiTiming && st.live);
  return aiOn ? st.live.heardSec < AI_FALLBACK_SEC : (st.autoHeard || 0) < 40;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until the new video's page data, title and duration are readable and no ad is playing.
 * The watch page element carries the current video id, which tells us the page has switched over;
 * the title must also have changed (or be the first one we've seen), with a long fallback.
 */
async function waitForVideoInfo(id, token) {
  const started = Date.now();
  while (st.loadToken === token && getVideoId(location.href) === id && Date.now() - started < 120000) {
    const video = getVideo();
    const title = getVideoTitle();
    const pageId = document.querySelector('ytd-watch-flexy')?.getAttribute('video-id');
    const pageReady = !pageId || pageId === id;
    const fresh = title && (title !== st.lastTitle || Date.now() - started > 8000);
    if (video && Number.isFinite(video.duration) && video.duration > 0 && pageReady && fresh
        && !isAdShowing(getPlayer())) {
      return { title, duration: video.duration };
    }
    await sleep(250);
  }
  return null;
}

async function loadLyrics(id) {
  const token = ++st.loadToken;
  st.transcribed = null;
  st.found = null;
  st.mismatch = false;
  st.mismatchDismissed = false;
  st.videoId = id;
  st.videoReady = false;
  st.offset = 0;
  st.offsetBase = null;
  st.autoOffset = null;
  st.autoFromSave = false;
  st.loudGuess = null;
  st.autoState = null;
  st.autoSync = null;
  st.voices = null;
  st.voiceCentres = null;
  st.marked = false;
  pitch.clear();
  prints.clear();
  st.live = null;
  st.liveAlt = null;
  st.liveMode = false;
  st.shown = null;
  st.overlay.setSchedule(null);
  st.panel.setOffset(0);
  st.panel.showResults(null);
  st.lyrics = { mayNotMatch: false, noLyrics: false, trackLabel: '', searching: true };
  refreshStatus();
  // a queued song's lyrics, looked up while the last song played: shown now, not after the page loads
  const pre = st.prefetch?.id === id && (st.prefetch.res?.lrc || st.prefetch.res?.lyricsfile) ? st.prefetch : null;
  st.prefetch = null;
  if (pre) {
    st.offset = pre.res.offset || 0;
    st.offsetBase = pre.res.offsetBase ?? null;
    st.panel.setOffset(st.offset);
    applyLyrics(pre.res, !!pre.res.mayNotMatch, pre.title);
  }

  const info = await waitForVideoInfo(id, token);
  if (!info || token !== st.loadToken) return;
  st.lastTitle = info.title;
  st.videoInfo = { id, title: info.title, duration: info.duration };
  st.videoReady = true;
  updateAiFlow();
  st.panel.setSearchText(info.title);
  if (pre) return;
  const res = await send({ type: M.LYRICS_AUTO, videoId: id, title: info.title, duration: info.duration });
  if (token !== st.loadToken) return;
  st.offset = res?.offset || 0;
  st.offsetBase = res?.offsetBase ?? null;
  st.panel.setOffset(st.offset);
  applyLyrics(res, !!res?.mayNotMatch);
}

/** Prefers LRCLIB's lyricsfile (real line ends, word timings); falls back to the LRC text. */
function toLines(res) {
  if (res?.lyricsfile) {
    try {
      const lines = linesFromLyricsfile(parseLyricsfile(res.lyricsfile));
      if (lines.length) return lines;
    } catch (err) {
      console.warn('karaoke: lyricsfile unreadable, using LRC', err);
    }
  }
  return res?.lrc ? buildLines(parseLrc(res.lrc)) : [];
}

function applyLyrics(res, mayNotMatch, title = getVideoTitle()) {
  // duets: "男：" / "女：" / a singer's name marks who sings (taken out of the text, coloured)
  // (shown coloured and labelled only with duet singers on: scheduleOf)
  const lines = singerMarks(toLines(res), res?.track?.artistName);
  // no marks, but two singers: their lines told apart by pitch as they're heard (updateVoices)
  st.marked = lines.some((l) => l.singer);
  st.voices = lines.length && (st.marked || isDuet(res?.track?.artistName, title)) ? [] : null;
  st.voiceCentres = null;
  pitch.clear();
  prints.clear();
  st.printsHeard = 0;
  const track = res?.track;
  st.found = { res, mayNotMatch, hasLines: lines.length > 0 };
  st.transcribed = null;
  st.mismatch = false;
  st.lines = lines;
  st.transcripts = [];
  st.history = [];
  st.matchedLines = 0;
  aiEvents.clear();
  st.emisCount = 0;
  st.emisDropped = 0;
  if (lines.length) aiEvents.add(videoNow(), 'lyrics', lines.length, st.al?.state ?? null);
  if (lines.length) send({ type: M.AUDIO_CONTROL, op: 'language', value: languageHint(lines) });
  sendAnalysisWanted();
  st.live = null;
  st.liveAlt = null;
  st.liveMode = false;
  st.shown = null;
  if (lines.length) {
    timingFor(lines, { duet: st.voices !== null }).then((t) => {
      t.live.voiceRuns = voiceRunsFor;
      if (t.alt) t.alt.voiceRuns = voiceRunsFor;
      if (st.lines !== lines) return;
      Object.assign(st, { live: t.live, liveAlt: t.alt, liveReading: t.reading, liveAltReading: t.altReading });
      aiEvents.add(videoNow(), 'reading', t.reading, t.altReading);
      givePreHeard(); // the song's start, if separated ahead
    });
  }
  st.track = track || null;
  st.lyricsSource = lines.length ? (lines.some((l) => 'words' in l) ? 'lyricsfile' : 'lrc') : null;
  const wordTimed = lines.some((l) => l.words);
  st.overlay.setSchedule(lines.length ? scheduleOf(lines) : null);
  st.autoSync = lines.length ? new AutoSync(lines) : null;
  givePreHeard(); // the song's start, if separated ahead
  st.autoOffset = typeof res?.autoOffset === 'number' ? res.autoOffset : null; // saved from an earlier lock
  st.savedAutoOffset = st.autoOffset;
  st.savedAutoBy = res?.autoBy ?? null;
  st.autoFromSave = st.autoOffset !== null;
  st.autoState = null;
  st.autoHeard = 0;
  st.loudGuess = null;
  st.lyrics = {
    mayNotMatch: lines.length > 0 && mayNotMatch,
    noLyrics: lines.length === 0,
    trackLabel: track ? `${track.artistName} – ${track.trackName}${wordTimed ? ' (word timing)' : ''}` : '',
    searching: false,
  };
  refreshStatus();
  if (!lines.length) enterTranscription(); // nothing found: show what's sung
}

function refreshStatus() {
  if (!st.panel) return;
  // mono defeats only the Classic remover (it cancels what both channels share); the AI separates
  // the voice from the sound itself
  st.panel.setStatus({
    ...st.audio, mono: !!st.audio.mono && st.engine.engine !== 'ai', ...st.lyrics,
    mismatch: st.mismatch, transcribing: !!st.transcribed, canGoBack: !!st.found?.hasLines,
    canTranscribe: canTranscribe() || !!st.transcribed, aiDown: aiDown(),
    hasLyrics: !st.transcribed && st.lines.length > 0,
    asrState: st.asr.state, asrFailReason: st.asr.failReason,
  });
  st.panel.setEngine({ choice: st.params.engine, ...st.engine, engine: aiActive() ? 'ai' : st.engine.engine,
    fallbackReason: st.fallbackReason });
  st.panel.setTranscription({ ...st.asr, matched: st.matchedLines, ai: aiActive(), heard: st.transcripts.length });
  st.panel.setAiTiming({ enabled: !!st.params.aiTiming, ai: aiActive(), ...st.al,
    timed: st.live?.timed.size ?? 0, total: st.lines.length });
  st.panel.setAutoSync({ enabled: !!st.params.autoSync, aiActive: aiActive(), state: st.autoState, offset: st.autoOffset,
    heard: st.autoHeard });
}
