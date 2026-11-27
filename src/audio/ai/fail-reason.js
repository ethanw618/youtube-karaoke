// Turns a raw AI startup error into a short reason for the panel. The full text is shown too.

/** @returns {string} */
export function failReason(raw) {
  const r = String(raw || '');
  if (r === 'too slow') return 'too slow';
  // Check WebAssembly/CSP first: onnxruntime prefixes every backend error with "[webgpu]".
  if (/Content Security Policy|wasm-unsafe-eval|wasm-eval|CompileError|WebAssembly/i.test(r)) {
    return 'WebAssembly blocked by the extension security policy';
  }
  if (/download|fetch|network|incomplete/i.test(r)) return 'model download failed';
  if (/GPU adapter|WebGPU is not supported|navigator\.gpu|requestAdapter/i.test(r)) return 'no WebGPU';
  return r.slice(0, 80) || 'unknown error';
}
