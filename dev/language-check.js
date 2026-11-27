// Dev-only: the transcriber worker given no language (transcribed lyrics): it should detect each
// clip set's language from the audio and transcribe in it, not in English. Spoken test lines from
// dev/make-test-lines.sh, as two "songs" (ko-0..3, then en-0..3).
const log = (m) => { document.getElementById('log').textContent += `\n${m}`; };
const result = { runs: [] };
window.languageCheck = result;
const w = new Worker(new URL('../src/audio/transcriber-worker.js', import.meta.url), { type: 'module' });
const load = async (file) => {
  const buf = await (await fetch(`asr-lines/${file}`)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buf)).getChannelData(0);
};
const jobs = [];
for (const [song, lang] of [[1, 'ko'], [2, 'en']]) for (let i = 0; i < 4; i++) jobs.push({ song, file: `${lang}-${i}.wav` });
let next = 0;
const send = async () => {
  if (next >= jobs.length) { result.done = true; log('done'); return; }
  const j = jobs[next];
  w.postMessage({ type: 'transcribe', id: next, audio: await load(j.file), rate: 16000, language: null, song: j.song });
};
w.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { log('ready'); send(); }
  else if (m.type === 'failed') { result.failed = m.reason; result.done = true; log(`failed: ${m.reason}`); }
  else if (m.type === 'text') {
    const run = { file: jobs[m.id].file, language: m.language, text: m.text, error: m.error };
    result.runs.push(run);
    log(`${run.file}: [${run.language}] ${run.text}${run.error ? ` (error: ${run.error})` : ''}`);
    next++;
    send();
  }
};
w.postMessage({ type: 'init' });
