// Smoke check: every file the manifest names exists. Run: node scripts/check-manifest.mjs
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @returns {string[]} manifest paths that don't exist under rootDir */
export function checkManifest(rootDir) {
  const m = JSON.parse(readFileSync(join(rootDir, 'manifest.json'), 'utf8'));
  const paths = [];
  if (m.background?.service_worker) paths.push(m.background.service_worker);
  for (const cs of m.content_scripts || []) paths.push(...(cs.js || []), ...(cs.css || []));
  if (m.action?.default_popup) paths.push(m.action.default_popup);
  if (m.options_page) paths.push(m.options_page);
  paths.push(...Object.values(m.icons || {}));
  for (const war of m.web_accessible_resources || []) {
    for (const res of war.resources || []) {
      // for globs like src/content/*.js, check the directory exists
      paths.push(res.includes('*') ? dirname(res) : res);
    }
  }
  return [...new Set(paths)].filter((p) => {
    const full = join(rootDir, p);
    return !existsSync(full) || (p.includes('.') === false && !statSync(full).isDirectory());
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const missing = checkManifest(join(dirname(fileURLToPath(import.meta.url)), '..'));
  for (const p of missing) console.log(`missing: ${p}`);
  process.exit(missing.length ? 1 : 0);
}
