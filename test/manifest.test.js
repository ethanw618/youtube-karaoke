import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkManifest } from '../scripts/check-manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('manifest lists only existing files', () => {
  assert.deepEqual(checkManifest(root), []);
});

test('reports files the manifest names but are missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kk-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    background: { service_worker: 'sw.js' },
    content_scripts: [{ matches: ['https://x/*'], js: ['a.js'], css: ['a.css'] }],
  }));
  writeFileSync(join(dir, 'a.js'), '');
  assert.deepEqual(checkManifest(dir).sort(), ['a.css', 'sw.js']);
});

import { readFileSync } from 'node:fs';
import { failReason } from '../src/audio/ai/fail-reason.js';

test('extension pages allow WebAssembly (the AI runtime needs it)', () => {
  const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const csp = m.content_security_policy?.extension_pages || '';
  assert.match(csp, /script-src[^;]*'self'/);
  assert.match(csp, /script-src[^;]*'wasm-unsafe-eval'/);
});

test('a CSP WebAssembly error is not reported as "no WebGPU"', () => {
  const raw = "no available backend found. ERR: [webgpu] RuntimeError: Aborted(CompileError: WebAssembly.instantiate(): "
    + "Compiling or instantiating WebAssembly module violates the following Content Security policy directive";
  assert.equal(failReason(raw), 'WebAssembly blocked by the extension security policy');
  assert.equal(failReason('Failed to get GPU adapter. You may need to enable flag'), 'no WebGPU');
  assert.equal(failReason('WebGPU is not supported in current environment'), 'no WebGPU');
  assert.equal(failReason('model download failed (404)'), 'model download failed');
  assert.equal(failReason('too slow'), 'too slow');
});
