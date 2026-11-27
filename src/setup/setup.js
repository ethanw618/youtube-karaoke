// Asks for microphone access once for the whole extension and shows a live level meter.

import { MIC_RETRY } from '../shared/messages.js';
import { MIC_CONSTRAINTS, meterPercent } from '../audio/mic.js';

const statusEl = document.getElementById('status');
const levelEl = document.getElementById('level');
const button = document.getElementById('allow');

async function startMeter() {
  try {
    // auto gain off, so the bar shows the mic as karaoke hears it (and Chrome leaves its level alone)
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS } });
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    // If karaoke is already running, let it pick up the mic now.
    chrome.runtime.sendMessage({ target: 'offscreen', type: MIC_RETRY }).catch(() => {});
    button.textContent = 'Microphone allowed';
    button.disabled = true;
    statusEl.textContent = 'Speak or sing — the bar should move. You can close this tab.';
    (function tick() {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      const rms = Math.sqrt(sum / buf.length);
      levelEl.style.width = `${meterPercent(rms)}%`;
      requestAnimationFrame(tick);
    })();
  } catch (err) {
    statusEl.textContent = err.name === 'NotAllowedError'
      ? 'Microphone access was blocked. Allow it from the icon in the address bar, then try again.'
      : `Couldn't open a microphone (${err.name}). Check that one is connected.`;
  }
}

button.addEventListener('click', startMeter);

navigator.permissions?.query({ name: 'microphone' }).then((p) => {
  if (p.state === 'granted') startMeter();
}).catch(() => {});
