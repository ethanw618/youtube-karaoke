import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIC_CONSTRAINTS, MIC_BOOST, micLevel, softClipCurve, meterPercent, migrateMicParams,
  micChoices, pickMicDevice, micAudioConstraints } from '../src/audio/mic.js';
import { DEFAULT_PARAMS } from '../src/shared/messages.js';

test('the mic is captured raw: no voice processing that would muffle or duck singing', () => {
  assert.equal(MIC_CONSTRAINTS.echoCancellation, false);
  assert.equal(MIC_CONSTRAINTS.noiseSuppression, false);
  assert.equal(MIC_CONSTRAINTS.autoGainControl, false);
});

test('a raw mic at the default volume is boosted to sit with full-level music', () => {
  // A raw (no AGC) voice is ~20 dB under a YouTube track; unity gain leaves it buried.
  // Mic volume 100% is what used to take 200% (+18 dB).
  assert.equal(MIC_BOOST, 8);
  assert.equal(micLevel({ micOn: true, micGain: 1 }, false), MIC_BOOST);
  assert.equal(micLevel({ micOn: true, micGain: 2 }, false), 2 * MIC_BOOST);
  assert.equal(micLevel({ micOn: true, micGain: 0.25 }, false), 0.25 * MIC_BOOST);
});

test('the mic is silent when off, at 0%, or on a non-watch page', () => {
  assert.equal(micLevel({ micOn: false, micGain: 1 }, false), 0);
  assert.equal(micLevel({ micOn: true, micGain: 0 }, false), 0);
  assert.equal(micLevel({ micOn: true, micGain: 1 }, true), 0);
});

test('the soft clipper passes normal singing untouched and rounds off peaks', () => {
  const n = 2049;
  const curve = softClipCurve(n);
  assert.equal(curve.length, n);
  const at = (x) => curve[Math.round((x + 1) / 2 * (n - 1))];
  assert.ok(Math.abs(at(0)) < 1e-6);
  assert.ok(Math.abs(at(0.3) - 0.3) < 1e-3, 'linear below the knee');
  assert.ok(Math.abs(at(-0.3) + 0.3) < 1e-3, 'symmetric');
  assert.ok(at(1) < 0.95 && at(1) > 0.8, 'loud peaks stay below full scale');
  for (let i = 1; i < n; i++) assert.ok(curve[i] >= curve[i - 1], 'monotonic');
});

test('reverb defaults to a full karaoke-room sound', () => {
  assert.equal(DEFAULT_PARAMS.reverb, 0.85);
  assert.equal(DEFAULT_PARAMS.micGain, 1);
});

test('a saved mic volume keeps sounding the same after the boost went up', () => {
  // saved before the boost was 8: the old 200% (×8) is the new 100%
  assert.deepEqual(migrateMicParams({ micGain: 2, reverb: 0.85 }), { micGain: 1, reverb: 0.85, micBoost: MIC_BOOST });
  assert.equal(migrateMicParams({ micGain: 0.5 }).micGain, 0.25);
  // already saved at this boost: unchanged
  assert.deepEqual(migrateMicParams({ micGain: 1.5, micBoost: MIC_BOOST }), { micGain: 1.5, micBoost: MIC_BOOST });
  // nothing saved yet: only the marker, so a later save isn't rescaled again
  assert.deepEqual(migrateMicParams(undefined), { micBoost: MIC_BOOST });
  assert.deepEqual(migrateMicParams(migrateMicParams({ micGain: 2 })), { micGain: 1, micBoost: MIC_BOOST });
});

test('the setup meter shows the level karaoke plays at Mic volume 100%', () => {
  assert.equal(meterPercent(0), 0);
  assert.equal(meterPercent(1 / MIC_BOOST), 100); // full scale after the boost
  assert.ok(Math.abs(meterPercent(0.1 / MIC_BOOST) - 200 / 3) < 1e-9); // −20 dBFS → two-thirds
  assert.equal(meterPercent(1e-6), 0); // noise floor reads empty
  assert.equal(meterPercent(1), 100);
});

// ---------- choosing the microphone ----------

const dev = (deviceId, label, kind = 'audioinput') => ({ deviceId, label, kind, groupId: 'g' });
const DEVICES = [
  dev('default', 'Default - Built-in Microphone'),
  dev('communications', 'Communications - Headset'),
  dev('built-in', 'Built-in Microphone'),
  dev('usb-1', 'USB Audio Interface'),
  dev('spk', 'Built-in Speakers', 'audiooutput'),
  dev('cam', 'FaceTime Camera', 'videoinput'),
];

test('the picker lists the inputs once each, with the system default first', () => {
  assert.deepEqual(micChoices(DEVICES), [
    { id: '', label: 'Default (Built-in Microphone)' },
    { id: 'built-in', label: 'Built-in Microphone' },
    { id: 'usb-1', label: 'USB Audio Interface' },
  ]);
});

test('inputs without a name (no permission yet) still get one', () => {
  assert.deepEqual(micChoices([dev('a', ''), dev('b', '')]), [
    { id: '', label: 'Default' },
    { id: 'a', label: 'Microphone 1' },
    { id: 'b', label: 'Microphone 2' },
  ]);
  assert.deepEqual(micChoices([]), [{ id: '', label: 'Default' }]);
});

test('the saved microphone is used while it is connected', () => {
  assert.equal(pickMicDevice('usb-1', DEVICES), 'usb-1');
});

test('a saved microphone that is gone falls back to the default', () => {
  assert.equal(pickMicDevice('unplugged', DEVICES), '');
  assert.equal(pickMicDevice('', DEVICES), '');
  assert.equal(pickMicDevice(undefined, DEVICES), '');
  // an output or camera with that id isn't a microphone
  assert.equal(pickMicDevice('spk', DEVICES), '');
  // Chrome's aliases are the default, not a device of their own
  assert.equal(pickMicDevice('default', DEVICES), '');
});

test('a chosen microphone is opened exactly, still with no voice processing', () => {
  assert.deepEqual(micAudioConstraints('usb-1'), { ...MIC_CONSTRAINTS, deviceId: { exact: 'usb-1' } });
  assert.deepEqual(micAudioConstraints(''), { ...MIC_CONSTRAINTS });
});

test('no microphone is chosen until one is picked', () => {
  assert.equal(DEFAULT_PARAMS.micDevice, '');
});
