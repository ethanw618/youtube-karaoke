// Where the phone queue keeps its things on this computer, and the room's secret (the k= in the
// QR code's link). The secret lasts ROOM_HOURS, so phones stay in the room when the server is
// restarted (Chrome restarts it with the karaoke tab); after that a new one starts a new room.

import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const ROOM_HOURS = 12;

/** This user's folder for the phone queue (the native host launcher, the room). */
export function dataDir() {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'YouTube Karaoke');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'YouTube Karaoke');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'youtube-karaoke');
}

/**
 * The room's secret: the saved one while it's young enough, else a new one (saved).
 * @param {{ file?: string, fresh?: boolean, now?: number }} [o] fresh: a new room now
 */
export function roomSecret({ file = path.join(dataDir(), 'party-room.json'), fresh = false, now = Date.now() } = {}) {
  if (!fresh) {
    try {
      const r = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof r.secret === 'string' && /^[\w-]{12}$/.test(r.secret) && now - r.at < ROOM_HOURS * 3600 * 1000) return r.secret;
    } catch { /* none yet */ }
  }
  const secret = crypto.randomBytes(9).toString('base64url');
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ secret, at: now }), { mode: 0o600 });
  } catch { /* a room for this run only */ }
  return secret;
}
