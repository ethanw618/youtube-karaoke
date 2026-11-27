// Dev-only: runs the extension's transcriber worker on one spoken test line (dev/make-test-lines.sh).
const log = (m) => { document.getElementById('log').textContent += `\n${m}`; };
const result = { progress: [] };
window.transcriberCheck = result;
const w = new Worker(new URL('../src/audio/transcriber-worker.js', import.meta.url), { type: 'module' });
const pcm = await (async () => {
  const buf = await (await fetch('asr-lines/ko-3.wav')).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buf)).getChannelData(0);
})();
w.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') result.progress.push(Math.round(m.fraction * 100));
  else if (m.type === 'ready') { result.ready = true; log('ready'); result.t0 = performance.now(); w.postMessage({ type: 'transcribe', id: 1, audio: pcm, language: 'korean' }); }
  else if (m.type === 'failed') { result.failed = m.reason; result.done = true; log(`failed: ${m.reason}`); }
  else if (m.type === 'text') { result.text = m.text; result.seconds = (performance.now() - result.t0) / 1000; result.done = true; log(`text: ${m.text}`); }
};
w.postMessage({ type: 'init' });
