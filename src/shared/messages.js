// Message types shared by the service worker, offscreen document and content script.
// Every message is { type, target?, ...payload }.

// service worker → offscreen (target: 'offscreen')
export const OFFSCREEN_START = 'offscreen:start'; // { streamId, engineId, params }
export const OFFSCREEN_STOP = 'offscreen:stop'; // {}
export const OFFSCREEN_PARAMS = 'offscreen:params'; // { params }
export const OFFSCREEN_PASSTHROUGH = 'offscreen:passthrough'; // { on }

// service worker → offscreen: pipeline control relayed from the content script
// op: 'engine' ('ai'|'classic') | 'route' ('engine'|'direct') | 'hold' (boolean) | 'flush'
//     | 'language' (Whisper language) | 'transcribe' (boolean: lyrics loaded and auto-sync on)
//     | 'voices' (boolean: a duet whose lyrics don't say who sings: voice prints wanted)
export const OFFSCREEN_CONTROL = 'offscreen:control'; // { op, value }
// a queued song's start, separated ahead (engine-worker.js 'pre'): { op: 'audio'|'status'|'prefill', … }
export const OFFSCREEN_PRE = 'offscreen:pre';
// the phone queue hosted here, through the relay (offscreen/party-host.js):
//   { op: 'start', relayUrl, room, token, secret } | { op: 'stop' } | { op: 'sync', body } → its sync
export const OFFSCREEN_PARTY = 'offscreen:party';

// offscreen → service worker
// { latencySeconds, mono, micError, error, engine, engineState, progress, failReason, underruns }
export const OFFSCREEN_STATUS = 'offscreen:status';
// offscreen → service worker → karaoke tab: separated-vocal loudness, for lyrics auto-sync
export const VOCAL_ACTIVITY = 'vocal:activity'; // { epochMs, frameSec, values: number[], pitch: number[]|null (Hz, 0 = none), dip: number[]|null, tone: number[]|null (12 per frame), lift: number[]|null, shr: number[]|null (overtones, audio/ai/pitch.js) }
// offscreen → service worker → karaoke tab: what the singer sang in one chunk (for lyrics sync)
// letter probabilities of the separated vocals (lyrics timing, experimental); data: q = round(−logp × 10)
export const EMISSIONS = 'vocal:emissions'; // { epochMs, frameSec, T, V, data: number[] }
// offscreen → service worker → karaoke tab: voice prints of the separated vocals (a duet's singers);
// each window 2 s from epochMs + t × 1000 (audio/voice-worker.js)
export const VOICE_PRINTS = 'vocal:prints'; // { epochMs, windows: [{ t, emb: number[] }] }
export const TRANSCRIPT = 'vocal:transcript'; // { epochMs, durationSec, spanFrom, spanTo, text } (span: sung part, s into the chunk)

// service worker → content script
export const KARAOKE_STATE = 'karaoke:state'; // { on }
export const AUDIO_STATUS = 'audio:status'; // { latencySeconds, mono, micError, error }

// content script → service worker
export const PARAMS_SET = 'params:set'; // { params }
export const PAGE_WATCH = 'page:watch'; // { isWatch }
export const LYRICS_AUTO = 'lyrics:auto'; // { videoId, title, duration } → { lrc, lyricsfile, track, mayNotMatch, offset }
export const LYRICS_SEARCH = 'lyrics:search'; // { query } → LrclibTrack[]
export const LYRICS_CHOOSE = 'lyrics:choose'; // { videoId, id } → { lrc, lyricsfile, track }
export const OFFSET_SET = 'offset:set'; // { videoId, offset, base } (base: auto-sync shift in use)
export const STATE_GET = 'state:get'; // {} → { on, params, status } for the asking tab
export const OPEN_SETUP = 'setup:open'; // {} opens the mic setup page
export const AUDIO_CONTROL = 'audio:control'; // { op, value } → relayed as OFFSCREEN_CONTROL
// skipping to a queued song without the look-ahead wait: its start, captured while muted, is
// separated ahead of time (all on this computer), then starts the output when it's skipped to
export const PRE_AUDIO = 'pre:audio'; // { id, seq, count, rate, l, r } (base64 16-bit PCM, in parts) → true
export const PRE_STATUS = 'pre:status'; // { id } → true once separated
export const PRE_PREFILL = 'pre:prefill'; // { id } → { ok, startSec } (output held, starting with it)
export const AUTO_OFFSET_SET = 'offset:auto'; // { videoId, autoOffset, by: 'ai'|'loudness' } → { offset } (manual offset, dropped if it no longer applies)
// the song queue: go to the next song in this tab, in-page (YouTube's own navigation, so the player
// and the next song's loaded hidden copy stay), or with a full page load if that didn't happen
export const QUEUE_PLAY = 'queue:play'; // { videoId, full? } → true if started
// the phone queue (party/server.mjs on this computer): the queue and song on screen out, the
// phones' requests in → { ok: true, joinUrl, ops } or { ok: false } when it isn't running
// a queued song's lyrics looked up ahead, into the service worker's cache → true if done
export const LYRICS_WARM = 'lyrics:warm'; // { videoId, title }
export const PARTY_SYNC = 'party:sync'; // { queue, now, shuffle, paused } (→ also host: PARTY_HOST's state)
// the phone queue's server, started by Chrome (native messaging: party/install.mjs sets it up once)
//   { on } → { state: 'off'|'starting'|'running'|'elsewhere'|'missing'|'failed', error }
//   elsewhere: one is already running (from a terminal); missing: not set up yet
export const PARTY_HOST = 'party:host';

// service worker → content script: is a (live) content script in this tab?
export const PING = 'kk:ping'; // {} → true

// setup page → offscreen (target: 'offscreen'): mic permission granted, try the mic again
export const MIC_RETRY = 'offscreen:mic-retry'; // {}

/** @typedef {{ strength: number, micOn: boolean, micGain: number, micDevice: string, reverb: number, engine: 'ai'|'classic', autoSync: boolean }} Params */
export const DEFAULT_PARAMS = { strength: 1, micOn: true, micGain: 1, reverb: 0.85, engine: 'ai', autoSync: true, aiTiming: true, duets: false, party: false, shuffle: false, micDevice: '' };
