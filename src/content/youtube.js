// Small helpers for YouTube's watch page. No DOM access at import time (tested in Node).

export const getPlayer = () => document.getElementById('movie_player');
export const getVideo = () => document.querySelector('#movie_player video');

export function getVideoId(url) {
  try {
    const u = new URL(url);
    return u.pathname === '/watch' ? u.searchParams.get('v') : null;
  } catch {
    return null;
  }
}

export const isWatchUrl = (url) => getVideoId(url) !== null;

export const isAdShowing = (playerEl) => !!playerEl && playerEl.classList.contains('ad-showing');

export function getVideoTitle() {
  const h1 = document.querySelector('h1.ytd-watch-metadata');
  const text = h1 && h1.textContent.trim();
  return text || document.title.replace(/\s*-\s*YouTube\s*$/, '').trim();
}

/**
 * URL for the hidden look-ahead copy. It must be a watch page: YouTube refuses embedded players
 * whose host page is youtube.com itself (error 152), and extension pages can't host embeds
 * either (no referrer, error 153). Watch pages may be framed by youtube.com (same origin).
 */
export function hiddenPlayerUrl(videoId, startSec) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(startSec || 0)}s`;
}

/** True while the page at `href` is still showing `videoId` (YouTube may move on to the next video). */
export function isSameVideo(href, videoId) {
  return getVideoId(href) === videoId;
}
