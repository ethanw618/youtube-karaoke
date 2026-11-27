// A compact, copyable report of what lyrics auto-sync saw, for troubleshooting a song that
// doesn't sync: lyric timings, separated-vocal loudness over time, and the chosen offsets.

const MAX_FRAMES = 3600; // latest 6 minutes at 10 Hz
const MAX_HISTORY = 300; // latest 10 minutes, one entry every 2 s
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

export function buildSyncReport({
  video = null, track = null, source = null, lines, sync, estimate,
  autoOffset = null, savedAutoOffset = null, manualOffset = 0, latencySeconds = null, transcripts = [], history = [], live = null,
  shown = null, at = null, reading = null, events = null, voices = null,
}) {
  const frames = sync ? sync.frameList().slice(-MAX_FRAMES).map(([t, v]) => [r1(t), r3(v)]) : [];
  return {
    v: 1,
    video,
    track: track && { id: track.id, artist: track.artistName, name: track.trackName, duration: track.duration },
    source,
    estimate: estimate && { state: estimate.state, offset: estimate.offset, confidence: r3(estimate.confidence || 0), heardSec: estimate.heardSec },
    autoOffset, savedAutoOffset, manualOffset,
    latencySeconds: latencySeconds === null ? null : r2(latencySeconds),
    anchors: sync ? sync.anchors.map(r2) : [],
    region: sync ? sync.region : null,
    transcripts: transcripts.map((x) => ({ t: r1(x.t), text: String(x.text).slice(0, 80), match: x.match ?? null })),
    lines: lines.map((l) => [r2(l.start), r2(l.end)]),
    // duets: [line, median pitch (Hz), voice given, cleanness (YIN dip), share of frames pitched,
    // tone (+ sounds like the low voice), overtones (lift, shr: two voices an octave apart),
    // voice print (+ sounds like the high voice)] (lyrics/voices.js)
    voices: voices ? lines.map((l, i) => {
      const v = typeof voices[i] === 'number' ? { f0: voices[i] } : voices[i];
      const n2 = (x) => (x == null ? null : r2(x));
      return [i, v ? Math.round(v.f0) : null, l.singer ?? null, v?.dip == null ? null : r3(v.dip), v?.pitched ?? null, v?.tone ?? null,
        n2(v?.lift), n2(v?.shr), n2(v?.print)];
    }) : null,
    frames,
    // what was in use over time: video time, lyrics shift (auto + manual), how far the hidden
    // copy was ahead, the visible video's speed, auto-sync state, region, underruns so far
    // lyrics timed from the singing (experimental): [line, start, end, mean letter log-prob], video time
    aiTimed: live ? [...live.timed.entries()].sort((a, b) => a[0] - b[0])
      .map(([i, t]) => [i, r2(t.start), r2(t.end), r2(t.logp)]) : null,
    aiLastRun: live?.lastRun ?? null,
    // how AI timing got going (video time): [t, 'lyrics', lines, model state] lyrics loaded;
    // [t, 'reading', first, other] timing model built; [t, 'model', state] its state changed;
    // [t, 'emis', from, to] its first outputs (song time covered); [t, 'drop', from, to, why?] one
    // dropped; [t, 'timed', line] a line first timed; [t, 'race', reading kept, first's mean, n,
    // other's mean, n] the reading race decided; [t, 'show'] its timing first shown; [t, 'seek', to]
    // a jump in the video; [t, 'phase', look-ahead phase, hidden copy's time, playing|paused]
    aiEvents: events,
    aiReading: reading, // how the lyrics are read for timing: cantonese, mandarin, japanese, latin
    // as shown (video time) for lines timed from the singing: [line, start, end, syllable start/end pairs…]
    aiShown: shown ? shown.flatMap((l, i) => (l.timed ? [[i, r2(l.start), r2(l.end),
      (l.words || []).flatMap((w) => [r2(w.start), r2(w.end)])]] : [])) : null,
    at: at === null ? null : r1(at), // video time when the report was copied
    // why lines weren't timed (latest try): [line, reason, mean letter log-prob, window end, details]
    aiTried: live?.tried ? [...live.tried.entries()].sort((a, b) => a[0] - b[0])
      .map(([i, x]) => [i, x.reason, x.mean, r1(x.at), ...(x.detail ? [x.detail] : [])]) : null,
    historyFields: 't,shift,lag,rate,state,region,underruns',
    history: history.slice(-MAX_HISTORY).map((h) => [
      r1(h.t), h.shift === null ? null : r2(h.shift), h.lag === null ? null : r2(h.lag), r2(h.rate),
      String(h.state || '?')[0].toUpperCase(), h.region ?? null, h.underruns ?? null,
    ]),
  };
}
