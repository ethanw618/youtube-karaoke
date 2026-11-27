// A "+ Karaoke queue" button on each video in the watch page's sidebar ("Up next" recommendations):
// adds that video to the song queue without leaving the page, or takes it out again.

import { isVideoId } from '../shared/queue.js';

const SCAN_MS = 1000; // YouTube adds sidebar videos as you scroll, and reuses their elements
const ITEMS = '#related yt-lockup-view-model, #secondary yt-lockup-view-model, #related ytd-compact-video-renderer, #secondary ytd-compact-video-renderer';

// a playlist or mix shows a stack of thumbnails (a music video's link has a list too: the radio
// YouTube starts from it, "&list=RD…&start_radio=1")
const COLLECTION = 'yt-collection-thumbnail-view-model, yt-collections-stack, ytd-playlist-thumbnail';

/** The video a sidebar link plays, or null if it's not a watch link. */
export function sidebarVideoId(href) {
  let u;
  try { u = new URL(href, 'https://www.youtube.com'); } catch { return null; }
  if (u.pathname !== '/watch') return null;
  const id = u.searchParams.get('v');
  return isVideoId(id) ? id : null;
}

export class QueueThumbs {
  /** @param {{ onToggle(song: { id: string, title: string }, queued: boolean): void }} h */
  constructor(h) {
    this.h = h;
    this.queued = new Set();
    this.timer = setInterval(() => this.#scan(), SCAN_MS);
  }

  /** @param {Array<{ id: string }>} queue */
  update(queue) {
    this.queued = new Set(queue.map((s) => s.id));
    this.#scan();
  }

  #scan() {
    for (const item of document.querySelectorAll(ITEMS)) {
      const link = item.querySelector('a.ytLockupViewModelContentImage, a#thumbnail');
      const thumb = item.querySelector('yt-thumbnail-view-model') || link;
      let b = item.querySelector('.kk-thumb-queue');
      const id = link && !item.querySelector(COLLECTION) && sidebarVideoId(link.getAttribute('href') || '');
      if (!id || !thumb) { b?.remove(); continue; }
      if (!b || b.parentElement !== thumb) { b?.remove(); b = this.#button(); thumb.appendChild(b); }
      const title = item.querySelector('h3')?.getAttribute('title') || item.querySelector('h3, #video-title')?.textContent.trim() || '';
      const queued = this.queued.has(id);
      if (b.dataset.id === id && b.dataset.queued === String(queued)) continue;
      b.dataset.id = id;
      b.dataset.title = title;
      b.dataset.queued = String(queued);
      b.textContent = queued ? '✓ In karaoke queue' : '+ Karaoke queue';
      b.title = queued ? 'Take this song out of the karaoke queue' : 'Sing this song next: add it to the karaoke queue';
      b.setAttribute('aria-label', b.title);
      b.classList.toggle('kk-queued', queued);
    }
  }

  #button() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kk-thumb-queue';
    // the thumbnail is a link: the click must not also open the video
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    for (const type of ['mousedown', 'pointerdown', 'touchstart']) b.addEventListener(type, (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      stop(e);
      const id = b.dataset.id;
      if (id) this.h.onToggle({ id, title: b.dataset.title || '' }, b.dataset.queued === 'true');
    });
    return b;
  }
}
