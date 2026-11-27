#!/usr/bin/env node
// One-time setup for the karaoke panel's "Start phone queue" button: registers the phone queue
// with Chrome (native messaging), so the extension can start and stop it without a terminal.
// Double-click "party/Install phone queue.command" (macOS), or run `npm run party:install`.
//
// It finds this extension in your browsers' profiles (an unpacked extension is listed with the
// folder it was loaded from), writes a small launcher for party/native-host.mjs with this
// computer's Node, and a manifest that lets only that extension start it.
//
//   node party/install.mjs [--id <extension id>]…   (if it can't find the extension itself)
//   node party/install.mjs --uninstall

import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dataDir } from './room.mjs';

export const HOST_NAME = 'com.youtube_karaoke.party';
const EXTENSION_ID = /^[a-p]{32}$/;

/** Chromium-based browsers' user-data folders, and where each looks for native hosts. */
export function browsers(platform = process.platform, home = os.homedir()) {
  if (platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support');
    return ['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Dev', 'Google/Chrome Canary', 'Chromium',
      'BraveSoftware/Brave-Browser', 'Microsoft Edge', 'Vivaldi'].map((d) => ({
      name: d, userData: path.join(base, d), hostsDir: path.join(base, d, 'NativeMessagingHosts'),
    }));
  }
  if (platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [['Google\\Chrome', 'Google/Chrome/User Data'], ['Chromium', 'Chromium/User Data'],
      ['BraveSoftware\\Brave-Browser', 'BraveSoftware/Brave-Browser/User Data'], ['Microsoft\\Edge', 'Microsoft/Edge/User Data']]
      .map(([key, d]) => ({ name: key, userData: path.join(local, d), regKey: `HKCU\\Software\\${key}\\NativeMessagingHosts\\${HOST_NAME}` }));
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'chromium', 'BraveSoftware/Brave-Browser',
    'microsoft-edge', 'vivaldi'].map((d) => ({
    name: d, userData: path.join(base, d), hostsDir: path.join(base, d, 'NativeMessagingHosts'),
  }));
}

/** The ids a profile's (Secure) Preferences give the extension loaded from `folder`. */
export function idsForFolder(prefs, folder, same = (a, b) => a === b) {
  const settings = prefs?.extensions?.settings || {};
  return Object.entries(settings)
    .filter(([id, e]) => EXTENSION_ID.test(id) && typeof e?.path === 'string' && same(e.path, folder))
    .map(([id]) => id);
}

const realpath = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };

/** This extension's ids in every profile of every browser found. */
function findIds(folder) {
  const want = realpath(folder);
  const same = (a) => realpath(a) === want;
  const ids = new Set();
  for (const b of browsers()) {
    let profiles = [];
    try { profiles = readdirSync(b.userData, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    for (const p of profiles) {
      for (const f of ['Secure Preferences', 'Preferences']) {
        try {
          const prefs = JSON.parse(readFileSync(path.join(b.userData, p, f), 'utf8'));
          for (const id of idsForFolder(prefs, folder, same)) ids.add(id);
        } catch { /* not a profile, or no such file */ }
      }
    }
  }
  return [...ids];
}

/** The manifest Chrome reads to start the host. */
export function hostManifest(launcher, ids) {
  return {
    name: HOST_NAME,
    description: 'YouTube Karaoke: the phone queue (QR code) on this computer',
    path: launcher,
    type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

/**
 * This Node by a path that lasts: the one on PATH if it's the same program (Homebrew's
 * /opt/homebrew/bin/node, not the versioned Cellar path an upgrade removes), else its own.
 */
function stableNode() {
  const exe = realpath(process.execPath);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (dir && existsSync(p) && realpath(p) === exe) return p;
  }
  return process.execPath;
}

/** A path as one word for sh: in single quotes (a quote in it closed, escaped, reopened). */
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
/** …and for a .bat line: in double quotes (which Windows paths can't hold), % doubled. */
export const batQuote = (s) => `"${String(s).replace(/%/g, '%%')}"`;

function writeLauncher(root) {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const host = path.join(root, 'party', 'native-host.mjs');
  if (process.platform === 'win32') {
    const file = path.join(dir, 'party-host.bat');
    writeFileSync(file, `@echo off\r\n${batQuote(stableNode())} ${batQuote(host)} %*\r\n`);
    return file;
  }
  const file = path.join(dir, 'party-host');
  // Chrome starts it with almost no environment: this computer's Node, by its full path
  // (quoted so a folder named with $, ` or " is still just a folder)
  writeFileSync(file, `#!/bin/sh\nexec ${shQuote(stableNode())} ${shQuote(host)} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

function install(root, extraIds) {
  const ids = [...new Set([...extraIds, ...findIds(root)])];
  if (!ids.length) {
    console.log(`Couldn't find YouTube Karaoke loaded from ${root} in any browser.`);
    console.log('Load it first (chrome://extensions → Developer mode → Load unpacked → this folder),');
    console.log('or pass its ID (shown on chrome://extensions):  npm run party:install -- --id <ID>');
    return false;
  }
  const launcher = writeLauncher(root);
  const manifest = JSON.stringify(hostManifest(launcher, ids), null, 2);
  const done = [];
  for (const b of browsers()) {
    if (!existsSync(b.userData)) continue; // not installed
    if (b.regKey) {
      const file = path.join(dataDir(), `${HOST_NAME}.json`);
      writeFileSync(file, manifest);
      try { execFileSync('reg', ['add', b.regKey, '/ve', '/t', 'REG_SZ', '/d', file, '/f'], { stdio: 'ignore' }); done.push(b.name); } catch { /* skip */ }
    } else {
      mkdirSync(b.hostsDir, { recursive: true });
      writeFileSync(path.join(b.hostsDir, `${HOST_NAME}.json`), manifest);
      done.push(b.name);
    }
  }
  console.log(`Phone queue set up for ${done.join(', ') || 'no browser found'} (extension ${ids.join(', ')}).`);
  console.log('In the karaoke panel, press "Start phone queue". (Moved the extension\'s folder or Node? Run this again.)');
  return done.length > 0;
}

function uninstall() {
  for (const b of browsers()) {
    if (b.regKey) { try { execFileSync('reg', ['delete', b.regKey, '/f'], { stdio: 'ignore' }); } catch { /* none */ } }
    else rmSync(path.join(b.hostsDir, `${HOST_NAME}.json`), { force: true });
  }
  rmSync(path.join(dataDir(), 'party-host'), { force: true });
  rmSync(path.join(dataDir(), 'party-host.bat'), { force: true });
  console.log('Phone queue setup removed.');
}

if (process.argv[1] && realpath(process.argv[1]) === realpath(fileURLToPath(import.meta.url))) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--uninstall')) uninstall();
  else {
    const ids = process.argv.flatMap((a, i, all) => (a === '--id' && EXTENSION_ID.test(all[i + 1] || '') ? [all[i + 1]] : []));
    process.exitCode = install(root, ids) ? 0 : 1;
  }
}
