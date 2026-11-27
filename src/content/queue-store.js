// The song queue in chrome.storage.local, shared by every YouTube tab (the logic is shared/queue.js).

import { QUEUE_KEY, normalizeQueue } from '../shared/queue.js';

export async function loadQueue() {
  const got = await chrome.storage.local.get(QUEUE_KEY).catch(() => ({}));
  return normalizeQueue(got[QUEUE_KEY]);
}

/** Applies fn(queue) → queue and saves it. @returns the new queue */
export async function editQueue(fn) {
  const next = normalizeQueue(fn(await loadQueue()));
  await chrome.storage.local.set({ [QUEUE_KEY]: next });
  return next;
}

/** Calls cb(queue) whenever any tab changes the queue. */
export function onQueueChange(cb) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && QUEUE_KEY in changes) cb(normalizeQueue(changes[QUEUE_KEY].newValue));
  });
}
