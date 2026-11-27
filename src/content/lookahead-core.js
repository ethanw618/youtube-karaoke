// Look-ahead playback, as a pure state machine.
//
// A hidden copy of the video plays L seconds ahead of the visible one and is the only audio
// source; the AI's output (delayed by L) therefore lines up with the visible video, which is muted.
//
// lookaheadStep(state, obs) → { state, actions }. The DOM wrapper (lookahead.js) observes both
// videos (every 250 ms and on play/pause events) and carries out the actions; all decisions live here.
//
// obs = { kind: 'start'|'tick'|'seeked'|'stop'|'adopt', L, now (ms), visible: { t, paused, ad, ended },
//         hidden: { t, paused, ad, ended, duration, error } | null,
//         next: { id, ready, feeding } | null, seekTo?, handover?, fedMs? }
//
// The song queue (shared/queue.js): `next` is the next song's hidden copy, loaded near the end of
// this one. Once this song's hidden copy has finished (its last L seconds are in the pipeline), the
// next one plays into the pipeline right behind them ('feedNext'); when this song ends, a
// 'stop' with handover holds the pipeline, and the next song's look-ahead 'adopt's the copy: its
// first seconds are already processed, so it starts without a countdown.

const BIG_DRIFT = 1; // s: re-prime
const SMALL_DRIFT = 0.04; // s: nudge the visible video's rate (it's muted, so this is silent;
                          // nudging the hidden copy would bend the backing track's pitch)
const MAX_NUDGE = 0.02;
const SEEK_SLACK = 0.5; // s: how far the hidden copy may be from where priming expects it
const STALL_MS = 10000; // no progress while priming → give up (autoplay blocked)
const END_GUARD = 0.25; // s

export const initialLookahead = () => ({
  phase: 'off', primeAt: null, rate: 1, countdown: null, adWait: false, resumeAfter: true,
  flushedAt: 0, progress: null, hiddenStartAt: null,
  nextFedId: null, // the next song whose start went into the pipeline behind this one's end
  quiet: false, // adopted with its start already fed: no "ready… 1" flash for the last moment
});

const act = (type, extra = {}) => ({ type, ...extra });
const audio = (op, value) => act('audio', { op, value });

function prime(state, T, obs, resume = true) {
  const now = obs.now ?? 0;
  const actions = [
    act('pauseVisible'), act('muteVisible', { on: true }), act('dimVisible', { on: true }),
    audio('route', 'engine'), audio('hold', false), audio('flush'),
    act('seekHidden', { t: T }), act('playHidden'),
  ];
  const countdown = Math.ceil(obs.L);
  actions.push(act('countdown', { seconds: countdown }));
  if (state.rate !== 1) actions.push(act('visibleRate', { rate: 1 }));
  // the flush drops whatever of the next song was fed: it starts over from its beginning
  if (state.nextFedId) actions.push(act('resetNext'));
  return {
    state: {
      ...state, phase: 'priming', primeAt: T, rate: 1, countdown, adWait: false, resumeAfter: resume,
      flushedAt: now, progress: null, hiddenStartAt: null, nextFedId: null, quiet: false,
    },
    actions,
  };
}

function fallback(state, reason) {
  const actions = [
    act('fallback', { reason }), act('muteVisible', { on: false }), act('dimVisible', { on: false }),
    act('countdown', { seconds: null }), act('pauseHidden'), audio('route', 'engine'), audio('hold', false),
  ];
  if ((state.phase === 'priming' && state.resumeAfter) || state.phase === 'visibleAd') actions.push(act('playVisible'));
  if (state.nextFedId) actions.push(act('resetNext')); // Classic has no delay: it would be heard now
  return { state: { ...state, phase: 'failed', countdown: null, nextFedId: null }, actions };
}

function complete(state, at) {
  if (!state.resumeAfter) {
    // primed after a seek while paused: stay paused, ready to resume instantly
    return {
      state: { ...state, phase: 'paused', countdown: null },
      actions: [audio('hold', true), act('pauseHidden'), act('dimVisible', { on: false }), act('countdown', { seconds: null })],
    };
  }
  return {
    state: { ...state, phase: 'running', countdown: null },
    actions: [act('playVisible', { at }), act('dimVisible', { on: false }), act('countdown', { seconds: null })],
  };
}

function primingTick(state, obs) {
  const { visible, hidden, L } = obs;
  const now = obs.now ?? 0;
  if (!hidden) return { state, actions: [] }; // hidden player still loading

  // Ads in the hidden copy: hold the pipeline (no ad audio may come out) and leave the ad alone.
  if (hidden.ad) {
    if (state.adWait) return { state, actions: [] };
    return {
      state: { ...state, adWait: true, countdown: null },
      actions: [audio('hold', true), act('countdown', { seconds: null, waiting: 'ad' })],
    };
  }
  if (state.adWait) return prime(state, state.primeAt, obs, state.resumeAfter); // ad over

  // The hidden copy isn't where priming needs it (seek lost before it loaded, or overridden).
  if (!hidden.ended && (hidden.t < state.primeAt - SEEK_SLACK || hidden.t > state.primeAt + L + SEEK_SLACK)) {
    return {
      state: { ...state, flushedAt: now, progress: null, hiddenStartAt: null },
      actions: [act('seekHidden', { t: state.primeAt }), audio('flush')],
    };
  }

  // No progress for too long: the hidden copy can't play (e.g. autoplay blocked).
  let progress = state.progress;
  if (!progress || Math.abs(hidden.t - progress.t) > 0.05) progress = { t: hidden.t, at: now };
  else if (!hidden.ended && now - progress.at > STALL_MS) {
    return fallback(state, 'the hidden player could not start (autoplay may be blocked)');
  }
  let hiddenStartAt = state.hiddenStartAt;
  if (hiddenStartAt === null && hidden.t >= state.primeAt && (!hidden.paused || hidden.ended)) {
    hiddenStartAt = now - (hidden.t - state.primeAt) * 1000;
  }
  const next = { ...state, progress, hiddenStartAt };

  // Near the end of the video the hidden copy can't get L ahead: finish on elapsed time instead.
  const nearEnd = hidden.duration > 0 && state.primeAt + L > hidden.duration - END_GUARD;
  const elapsed = hiddenStartAt === null ? 0 : (now - hiddenStartAt) / 1000;
  const wallOk = now - state.flushedAt >= (L - 0.5) * 1000;
  if (hidden.t >= state.primeAt + L && wallOk) return complete(next, hidden.t - L);
  if (nearEnd && hiddenStartAt !== null && elapsed >= L) return complete(next, state.primeAt + elapsed - L);

  const actions = [];
  if (!visible.paused) actions.push(act('pauseVisible')); // the user pressed play: keep waiting
  if (hidden.paused && !hidden.ended) actions.push(act('playHidden'));
  const remaining = nearEnd && hiddenStartAt !== null ? L - elapsed : state.primeAt + L - hidden.t;
  const countdown = Math.max(1, Math.ceil(remaining));
  if (countdown !== state.countdown && !(state.quiet && remaining <= 1)) actions.push(act('countdown', { seconds: countdown }));
  return { state: { ...next, countdown }, actions };
}

function runningTick(state, obs) {
  const { visible, hidden, L } = obs;
  if (!hidden) return { state, actions: [] };
  if (hidden.ad) {
    return {
      state: { ...state, phase: 'priming', primeAt: visible.t, adWait: true, resumeAfter: true, countdown: null },
      actions: [act('pauseVisible'), act('dimVisible', { on: true }), audio('hold', true),
        act('countdown', { seconds: null, waiting: 'ad' })],
    };
  }
  if (visible.paused) {
    const actions = [audio('hold', true), act('pauseHidden')];
    if (state.nextFedId) actions.push(act('pauseNext')); // held input is dropped: the next song waits too
    return { state: { ...state, phase: 'paused' }, actions };
  }
  if (hidden.ended) {
    // the last L seconds are already in the pipeline: the next song's start goes in right behind
    // them (once per song: a different next song chosen meanwhile starts with a countdown instead)
    const n = obs.next;
    if (n?.ready && !n.feeding && !state.nextFedId && !visible.ended) {
      return { state: { ...state, nextFedId: n.id }, actions: [act('feedNext')] };
    }
    return { state, actions: [] };
  }
  const err = hidden.t - visible.t - L;
  if (Math.abs(err) > BIG_DRIFT) return prime(state, visible.t, obs);
  // err > 0: the hidden copy is too far ahead, so the visible video speeds up to catch up
  const rate = Math.abs(err) > SMALL_DRIFT
    ? 1 + Math.min(MAX_NUDGE, Math.max(-MAX_NUDGE, err * 0.5))
    : 1;
  if (rate === state.rate) return { state, actions: [] };
  return { state: { ...state, rate }, actions: [act('visibleRate', { rate })] };
}

/**
 * The next song's look-ahead takes over its hidden copy, which fed the pipeline for fedMs before
 * the previous song ended: priming carries on from there (no flush, no seek). Nothing fed (the
 * song was skipped to, or its copy wasn't ready in time): an ordinary start from its beginning.
 */
function adopt(state, obs) {
  const fed = obs.fedMs || 0;
  if (!(fed > 0)) return prime(state, obs.startT ?? 0, obs);
  const now = obs.now ?? 0;
  const T = obs.startT ?? 0;
  const remaining = T + obs.L - (obs.hidden?.t ?? T + fed / 1000);
  const actions = [
    act('pauseVisible'), act('muteVisible', { on: true }), act('dimVisible', { on: true }),
    audio('route', 'engine'), audio('hold', false), act('playHidden'),
  ];
  const countdown = remaining > 1 ? Math.ceil(remaining) : null;
  if (countdown) actions.push(act('countdown', { seconds: countdown }));
  return {
    state: {
      ...initialLookahead(), phase: 'priming', primeAt: T, countdown, resumeAfter: true,
      flushedAt: now - fed, hiddenStartAt: now - fed, quiet: true,
    },
    actions,
  };
}

/** @returns {{ state: object, actions: Array<{ type: string }> }} */
export function lookaheadStep(state, obs) {
  if (obs.kind === 'start') return prime(state, obs.visible.t, obs);
  if (obs.kind === 'adopt') return adopt(state, obs);
  if (obs.kind === 'stop' && obs.handover) {
    // on to the next song, whose start may be in the pipeline: hold it there (the AI stays
    // attached), with the next song's copy paused, until its look-ahead adopts it
    const actions = [act('pauseNext'), audio('hold', true), act('pauseHidden'), act('countdown', { seconds: null })];
    if (state.rate !== 1) actions.push(act('visibleRate', { rate: 1 }));
    return { state: initialLookahead(), actions };
  }
  if (obs.kind === 'stop') {
    const actions = [
      act('pauseHidden'), act('muteVisible', { on: false }), act('dimVisible', { on: false }),
      audio('route', 'engine'), audio('hold', false), act('countdown', { seconds: null }),
    ];
    if (state.phase === 'priming' && state.resumeAfter) actions.push(act('playVisible'));
    if (state.rate !== 1) actions.push(act('visibleRate', { rate: 1 }));
    return { state: initialLookahead(), actions };
  }
  if (state.phase === 'off' || state.phase === 'failed') return { state, actions: [] };
  if (obs.kind === 'seeked') {
    if (state.phase === 'visibleAd') return { state, actions: [] };
    const resume = state.phase === 'paused' ? false : state.phase === 'priming' ? state.resumeAfter : true;
    return prime(state, obs.seekTo, obs, resume);
  }

  // tick
  if (obs.hidden?.error) return fallback(state, obs.hidden.error);
  if (obs.visible.ad && state.phase !== 'visibleAd') {
    return {
      state: { ...state, phase: 'visibleAd', countdown: null },
      actions: [act('pauseHidden'), audio('route', 'direct'), act('muteVisible', { on: false }),
        ...(state.nextFedId ? [act('pauseNext')] : [])], // the tab's sound is heard as is
    };
  }
  switch (state.phase) {
    case 'priming': return primingTick(state, obs);
    case 'running': return runningTick(state, obs);
    case 'paused':
      if (!obs.visible.paused) {
        const actions = obs.hidden?.ended ? [audio('hold', false)] : [act('playHidden'), audio('hold', false)];
        if (state.nextFedId) actions.push(act('feedNext'));
        return { state: { ...state, phase: 'running' }, actions };
      }
      return { state, actions: [] };
    case 'visibleAd':
      if (!obs.visible.ad) return prime(state, obs.visible.t, obs);
      return { state, actions: [] };
    default:
      return { state, actions: [] };
  }
}
