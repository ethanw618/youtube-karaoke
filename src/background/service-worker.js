// Service worker: turns karaoke on/off per tab, manages the offscreen audio document,
// relays messages, and looks up lyrics on LRCLIB.

import * as M from '../shared/messages.js';
import { migrateMicParams } from '../audio/mic.js';
import { DEFAULT_ENGINE } from '../audio/engines/registry.js';
import { searchLrclib as searchLrclibLive, getLrclib as getLrclibLive } from '../lyrics/lrclib.js';
import { pickResult } from '../lyrics/pick.js';
import { searchLoose, autoQueries } from '../lyrics/search.js';
import { applyAutoOffset, applyManualOffset } from '../shared/offset-rules.js';
import { isVideoId } from '../shared/queue.js';
import { PARTY_PORT } from '../shared/party.js';
import { RELAY_URL } from '../shared/relay-config.js';

// ---------- the phone queue through the relay: hosted by the offscreen document ----------

const ROOM_HOURS = 12; // the room (its QR code) lasts this long, so phones stay in across restarts
const randomId = (bytes) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The relay's address: storage's (a dev or a fork), else relay-config.js's; '' for none. */
async function relayUrl() {
  const { relayUrl: own } = await chrome.storage.local.get('relayUrl').catch(() => ({}));
  const url = typeof own === 'string' ? own : RELAY_URL;
  return /^https?:\/\/[^\s]+$/.test(url) ? url.replace(/\/+$/, '') : '';
}

/** This computer's room on the relay: its id (in the QR link), secret (in its #) and host token. */
async function relayRoom(url) {
  const { partyRoom: r } = await chrome.storage.local.get('partyRoom').catch(() => ({}));
  if (r && r.url === url && Date.now() - r.at < ROOM_HOURS * 3600 * 1000) return r;
  const room = { url, room: randomId(12), secret: randomId(9), token: randomId(18), at: Date.now() };
  await chrome.storage.local.set({ partyRoom: room });
  return room;
}

let relayHost = { state: 'off', error: null };

async function relayStart(url) {
  const r = await relayRoom(url);
  const ok = await toOffscreen({ type: M.OFFSCREEN_PARTY, op: 'start', relayUrl: url, room: r.room, token: r.token, secret: r.secret });
  relayHost = ok ? { state: 'starting', error: null } : { state: 'off', error: null }; // no offscreen: the karaoke is off
  return relayHost;
}

function relayStop() {
  relayHost = { state: 'off', error: null };
  toOffscreen({ type: M.OFFSCREEN_PARTY, op: 'stop' });
  return relayHost;
}

// The phone queue's server, run by Chrome while this port is open (native messaging host
// party/native-host.mjs; an open port also keeps this service worker running).
const PARTY_HOST_NAME = 'com.youtube_karaoke.party';
let partyHost = { port: null, state: 'off', error: null };
const partyHostState = () => ({ state: partyHost.state, error: partyHost.error });

function partyHostStart() {
  if (partyHost.port) return;
  let port;
  try {
    port = chrome.runtime.connectNative(PARTY_HOST_NAME);
  } catch (err) {
    partyHost = { port: null, state: 'missing', error: String(err?.message || err) };
    return;
  }
  partyHost = { port, state: 'starting', error: null };
  port.onMessage.addListener((m) => {
    if (partyHost.port !== port) return;
    if (m?.type === 'started') partyHost.state = 'running';
    else if (m?.type === 'failed') {
      partyHost.state = m.code === 'EADDRINUSE' ? 'elsewhere' : 'failed';
      partyHost.error = typeof m.reason === 'string' ? m.reason.slice(0, 200) : null;
    }
  });
  port.onDisconnect.addListener(() => {
    if (partyHost.port !== port) return;
    const err = chrome.runtime.lastError?.message || '';
    // not set up (or set up for another copy of the extension): the host's manifest isn't there or
    // doesn't name this extension
    const missing = /not found|forbidden|not allowed|no such/i.test(err);
    const state = missing ? 'missing' : ['elsewhere', 'failed'].includes(partyHost.state) ? partyHost.state
      : partyHost.state === 'starting' ? 'failed' : 'off';
    partyHost = { port: null, state, error: err || partyHost.error };
  });
}

function partyHostStop() {
  const port = partyHost.port;
  partyHost = { port: null, state: 'off', error: null };
  if (port) {
    try { port.postMessage({ type: 'stop' }); } catch { /* gone */ }
    port.disconnect();
  }
}

// LRCLIB answers, kept for a while in session storage (memory; gone when the browser closes): the
// queued songs' lyrics are looked up ahead (LYRICS_WARM), so a song's own lookup when it starts is
// instant. Only song titles go to LRCLIB, as always.
const LRCLIB_CACHE_MS = 2 * 60 * 60 * 1000;
const LRCLIB_CACHE_MAX = 120; // session storage holds 10 MB; a search answer can be ~100 kB
const lrclibMemo = new Map(); // key → promise, for lookups in flight
async function cachedLrclib(key, live) {
  const sk = `lrclib:${key}`;
  const got = (await chrome.storage.session.get(sk).catch(() => ({})))[sk];
  if (got && Date.now() - got.at < LRCLIB_CACHE_MS) return got.v;
  if (lrclibMemo.has(key)) return lrclibMemo.get(key);
  const p = live().then(async (v) => {
    await chrome.storage.session.set({ [sk]: { at: Date.now(), v } }).catch(() => {});
    trimLrclibCache();
    return v;
  }).finally(() => lrclibMemo.delete(key));
  lrclibMemo.set(key, p);
  return p;
}
async function trimLrclibCache() {
  const all = await chrome.storage.session.get(null).catch(() => ({}));
  const keys = Object.keys(all).filter((k) => k.startsWith('lrclib:')).sort((a, b) => all[a].at - all[b].at);
  if (keys.length > LRCLIB_CACHE_MAX) await chrome.storage.session.remove(keys.slice(0, keys.length - LRCLIB_CACHE_MAX)).catch(() => {});
}
const searchLrclib = (q) => cachedLrclib(`q:${q}`, () => searchLrclibLive(q));
const getLrclib = (id) => cachedLrclib(`id:${id}`, () => getLrclibLive(id));

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const SETUP_URL = 'src/setup/setup.html';
const YT_RE = /^https:\/\/www\.youtube\.com\//;

// The service worker can be stopped at any time, so session state lives in storage.session.
async function getSession() {
  const { karaokeTabId = null, status = null, setupOpened = false } =
    await chrome.storage.session.get(['karaokeTabId', 'status', 'setupOpened']);
  return { karaokeTabId, status, setupOpened };
}
const setSession = (patch) => chrome.storage.session.set(patch);

async function getParams() {
  const { params } = await chrome.storage.local.get('params');
  return { ...M.DEFAULT_PARAMS, ...migrateMicParams(params) };
}

function sendToTab(tabId, msg) {
  return chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

function toOffscreen(msg) {
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg }).catch(() => {});
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Plays the karaoke mix: tab audio with vocals removed, plus the microphone.',
  });
}

async function closeOffscreen() {
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
}

function flashBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text });
  setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }), 2000);
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.url || !YT_RE.test(tab.url)) { flashBadge(tab.id, '?'); return; }
  const { karaokeTabId } = await getSession();
  if (karaokeTabId === tab.id) { await stopKaraoke(); return; }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch (err) {
    console.error('karaoke: tab capture failed', err);
    flashBadge(tab.id, 'ERR');
    return;
  }
  if (karaokeTabId !== null) await stopKaraoke();
  await ensureContentScript(tab.id);
  await startKaraoke(tab.id, streamId);
});

// Tabs opened before the extension was installed or reloaded have no (live) content script,
// which would leave audio running with no overlay or panel. Inject one if needed.
async function ensureContentScript(tabId) {
  const alive = await chrome.tabs.sendMessage(tabId, { type: M.PING }).catch(() => false);
  if (alive) return;
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content/overlay.css'] });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/loader.js'] });
}

async function startKaraoke(tabId, streamId) {
  await setSession({ karaokeTabId: tabId, status: null });
  await ensureOffscreen();
  const params = await getParams();
  const { devEngine } = await chrome.storage.local.get('devEngine');
  // devEngine (dev override) wins; otherwise the AI loads in the background if params.engine is 'ai'
  await toOffscreen({ type: M.OFFSCREEN_START, streamId, engineId: devEngine || params.engine || DEFAULT_ENGINE, params });
  chrome.action.setBadgeText({ tabId, text: 'ON' });
  await sendToTab(tabId, { type: M.KARAOKE_STATE, on: true });
}

async function stopKaraoke() {
  partyHostStop(); // the phone queue goes with the karaoke (it starts again with it, if left on)
  relayHost = { state: 'off', error: null }; // (the relay's room host goes with the offscreen document)
  const { karaokeTabId } = await getSession();
  await setSession({ karaokeTabId: null, status: null });
  await toOffscreen({ type: M.OFFSCREEN_STOP });
  await closeOffscreen();
  if (karaokeTabId !== null) {
    chrome.action.setBadgeText({ tabId: karaokeTabId, text: '' }).catch(() => {});
    await sendToTab(karaokeTabId, { type: M.KARAOKE_STATE, on: false });
  }
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getSession()).karaokeTabId === tabId) await stopKaraoke();
});

// A full navigation (reload, leaving YouTube) in the karaoke tab turns karaoke off.
// YouTube's in-page navigation between videos doesn't commit a new document, so it keeps going.
// (except the song queue's own page load of the next song: QUEUE_PLAY with full)
chrome.webNavigation.onCommitted.addListener(async (d) => {
  if (d.frameId !== 0) return;
  const { karaokeTabId, queueNav } = await chrome.storage.session.get(['karaokeTabId', 'queueNav']);
  if (karaokeTabId !== d.tabId) return;
  if (queueNav?.tabId === d.tabId && d.url.includes(`v=${queueNav.videoId}`)) {
    await setSession({ queueNav: null });
    return;
  }
  await stopKaraoke();
});
// Prerendered navigations can activate without a main-frame commit, so also watch the URL.
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (change.url && !YT_RE.test(change.url) && (await getSession()).karaokeTabId === tabId) await stopKaraoke();
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: SETUP_URL });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = HANDLERS[msg.type];
  if (!handler || msg.target === 'offscreen') return false;
  Promise.resolve(handler(msg, sender)).then(sendResponse, (err) => {
    console.error('karaoke:', msg.type, err);
    sendResponse(null);
  });
  return true;
});

/**
 * Runs in the page (MAIN world): YouTube's own in-page navigation to a video, as its links do.
 * Content scripts can't send it: an event's detail doesn't cross from their world to the page's.
 */
function ytNavigate(videoId) {
  const app = document.querySelector('ytd-app');
  if (!app) return false;
  const url = `/watch?v=${videoId}`;
  const endpoint = {
    commandMetadata: { webCommandMetadata: { url, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
    watchEndpoint: { videoId },
  };
  app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
  return true;
}

const brief = (t) => ({
  id: t.id, trackName: t.trackName, artistName: t.artistName, duration: t.duration, hasWordSync: !!t.hasWordSync,
});

const HANDLERS = {
  async [M.OFFSCREEN_STATUS](msg) {
    const { karaokeTabId, setupOpened } = await getSession();
    const { type: _type, ...status } = msg;
    await setSession({ status });
    if (msg.micError === 'denied' && !setupOpened) {
      await setSession({ setupOpened: true });
      chrome.tabs.create({ url: SETUP_URL });
    }
    if (karaokeTabId !== null) await sendToTab(karaokeTabId, { type: M.AUDIO_STATUS, ...status });
    if (msg.error) {
      // The offscreen page has already released the capture; turn karaoke off and say so on the icon.
      console.error('karaoke: audio failed:', msg.error);
      await stopKaraoke();
      if (karaokeTabId !== null) flashBadge(karaokeTabId, 'ERR');
    }
  },

  [M.OPEN_SETUP]() {
    chrome.tabs.create({ url: SETUP_URL });
  },

  async [M.STATE_GET](_msg, sender) {
    const { karaokeTabId, status } = await getSession();
    return { on: sender.tab?.id === karaokeTabId, params: await getParams(), status };
  },

  async [M.PARAMS_SET](msg) {
    const params = { ...(await getParams()), ...msg.params };
    await chrome.storage.local.set({ params });
    await toOffscreen({ type: M.OFFSCREEN_PARAMS, params });
    return params;
  },

  async [M.PAGE_WATCH](msg, sender) {
    if ((await getSession()).karaokeTabId !== sender.tab?.id) return;
    await toOffscreen({ type: M.OFFSCREEN_PASSTHROUGH, on: !msg.isWatch });
  },

  /** A queued song's lyric lookups done ahead into the cache (nothing is picked or saved yet). */
  async [M.LYRICS_WARM]({ videoId, title }) {
    if (!isVideoId(videoId) || typeof title !== 'string' || !title.trim()) return false;
    const saved = (await chrome.storage.local.get(`video:${videoId}`))[`video:${videoId}`] || {};
    try {
      if (saved.lyricsId) await getLrclib(saved.lyricsId);
      else for (const q of autoQueries(title)) await searchLrclib(q);
      return true;
    } catch {
      return false;
    }
  },

  async [M.LYRICS_AUTO]({ videoId, title, duration }) {
    const key = `video:${videoId}`;
    const saved = (await chrome.storage.local.get(key))[key] || {};
    const offset = saved.offset || 0;
    const autoOffset = typeof saved.autoOffset === 'number' ? saved.autoOffset : null;
    const autoBy = saved.autoBy ?? null; // what found it (offset-rules.js savedOffsetHolds)
    const offsetBase = typeof saved.offsetBase === 'number' ? saved.offsetBase : null; // the shift it was made at
    try {
      if (saved.lyricsId) {
        const track = await getLrclib(saved.lyricsId);
        return { lrc: track.syncedLyrics, lyricsfile: track.lyricsfile || null, track: brief(track),
          mayNotMatch: !!saved.mayNotMatch, offset, offsetBase, autoOffset, autoBy };
      }
      // artist and song, then the other names the title gives in brackets (Korean MV titles:
      // "아이유(IU) _ 밤편지(Through the Night)"), then the song alone; the first result that fits
      // the video's length wins, else the closest one found
      let picked = { result: null, mayNotMatch: false };
      for (const q of autoQueries(title)) {
        const p = pickResult(await searchLrclib(q), duration, { title });
        if (p.result && !p.mayNotMatch) { picked = p; break; }
        if (p.result && !picked.result) picked = p;
      }
      if (!picked.result) return { lrc: null, track: null, mayNotMatch: false, offset, offsetBase, autoOffset, autoBy };
      await chrome.storage.local.set({
        [key]: { ...saved, lyricsId: picked.result.id, mayNotMatch: picked.mayNotMatch, offset },
      });
      return { lrc: picked.result.syncedLyrics, lyricsfile: picked.result.lyricsfile || null,
        track: brief(picked.result), mayNotMatch: picked.mayNotMatch, offset, offsetBase, autoOffset, autoBy };
    } catch (err) {
      console.warn('karaoke: lyrics lookup failed', err);
      return { lrc: null, track: null, mayNotMatch: false, offset, offsetBase, autoOffset, autoBy, error: 'network' };
    }
  },

  async [M.LYRICS_SEARCH]({ query }) {
    // the typed text first, then looser forms of it (a pasted video title finds nothing as is)
    return (await searchLoose(query, (q) => searchLrclib(q))).map(brief);
  },

  async [M.LYRICS_CHOOSE]({ videoId, id }) {
    const key = `video:${videoId}`;
    const saved = (await chrome.storage.local.get(key))[key] || {};
    const track = await getLrclib(id);
    await chrome.storage.local.set({ [key]: { ...saved, lyricsId: id, mayNotMatch: false } });
    return { lrc: track.syncedLyrics, lyricsfile: track.lyricsfile || null, track: brief(track) };
  },

  [M.PRE_AUDIO](msg) { return toOffscreen({ ...msg, type: M.OFFSCREEN_PRE, op: 'audio' }); },
  [M.PRE_STATUS](msg) { return toOffscreen({ ...msg, type: M.OFFSCREEN_PRE, op: 'status' }); },
  [M.PRE_PREFILL](msg) { return toOffscreen({ ...msg, type: M.OFFSCREEN_PRE, op: 'prefill' }); },

  async [M.PARTY_HOST]({ on }) {
    const url = await relayUrl();
    if (url) return on ? relayStart(url) : relayStop();
    if (on) partyHostStart(); else partyHostStop();
    return partyHostState();
  },

  async [M.PARTY_SYNC]({ queue, now, shuffle, paused }) {
    if (await relayUrl()) {
      const r = await toOffscreen({ type: M.OFFSCREEN_PARTY, op: 'sync', body: { queue, now, shuffle: shuffle === true, paused: paused === true } });
      if (!r?.ok) { relayHost = { state: 'off', error: null }; return { ok: false, host: relayHost }; }
      relayHost = { state: r.relay.online ? 'running' : 'starting', error: r.relay.error };
      return { ok: true, joinUrl: r.joinUrl, ops: r.ops, relay: r.relay, host: relayHost };
    }
    try {
      const r = await fetch(`http://127.0.0.1:${PARTY_PORT}/host/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Karaoke-Host': '1' },
        body: JSON.stringify({ queue, now, shuffle: shuffle === true, paused: paused === true }),
        signal: AbortSignal.timeout(2500),
      });
      if (!r.ok) return { ok: false, host: partyHostState() };
      const j = await r.json();
      return { ok: true, joinUrl: typeof j.joinUrl === 'string' ? j.joinUrl : null, ops: Array.isArray(j.ops) ? j.ops : [], host: partyHostState() };
    } catch {
      return { ok: false, host: partyHostState() }; // not running
    }
  },

  async [M.QUEUE_PLAY]({ videoId, full = false }, sender) {
    const tabId = sender.tab?.id;
    if (tabId === undefined || !isVideoId(videoId)) return false;
    if (full) {
      // karaoke stays on through this page load (onCommitted); the capture follows the tab
      await setSession({ queueNav: { tabId, videoId } });
      await chrome.tabs.update(tabId, { url: `https://www.youtube.com/watch?v=${videoId}` });
      return true;
    }
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: ytNavigate, args: [videoId] });
    return !!res?.result;
  },

  async [M.AUDIO_CONTROL]({ op, value }, sender) {
    if ((await getSession()).karaokeTabId !== sender.tab?.id) return;
    await toOffscreen({ type: M.OFFSCREEN_CONTROL, op, value });
  },

  async [M.VOCAL_ACTIVITY](msg) {
    const { karaokeTabId } = await getSession();
    if (karaokeTabId !== null) await sendToTab(karaokeTabId, msg);
  },

  async [M.TRANSCRIPT](msg) {
    const { karaokeTabId } = await getSession();
    if (karaokeTabId !== null) await sendToTab(karaokeTabId, msg);
  },

  async [M.VOICE_PRINTS](msg) {
    const { karaokeTabId } = await getSession();
    if (karaokeTabId !== null) await sendToTab(karaokeTabId, msg);
  },

  async [M.EMISSIONS](msg) {
    const { karaokeTabId } = await getSession();
    if (karaokeTabId !== null) await sendToTab(karaokeTabId, msg);
  },

  // Auto-sync locked: store it, dropping a manual fine-tune that no longer applies (offset-rules.js).
  async [M.AUTO_OFFSET_SET]({ videoId, autoOffset, by }) {
    const key = `video:${videoId}`;
    const saved = (await chrome.storage.local.get(key))[key] || {};
    const next = applyAutoOffset(saved, autoOffset, by);
    await chrome.storage.local.set({ [key]: next });
    return { offset: next.offset || 0 };
  },

  async [M.OFFSET_SET]({ videoId, offset, base = null }) {
    const key = `video:${videoId}`;
    const saved = (await chrome.storage.local.get(key))[key] || {};
    await chrome.storage.local.set({ [key]: applyManualOffset(saved, offset, base) });
  },
};
