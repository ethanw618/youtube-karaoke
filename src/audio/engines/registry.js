// Available vocal-removal engines. 'inline' engines run on the audio thread (statically imported by
// host-worklet.js); 'buffered' engines run in engine-worker.js and are loaded by module path.

export const ENGINES = {
  classic: { kind: 'inline' },
  'classic-buffered-test': { kind: 'buffered', module: './classic-buffered.js' },
  ai: { kind: 'buffered', module: './ai.js' },
};

export const DEFAULT_ENGINE = 'classic';
