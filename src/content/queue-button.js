// "+ Karaoke queue" button under the video title on every YouTube watch page (any tab, karaoke on
// or off): adds the video to the song queue, or takes it out again.

const ENSURE_MS = 1000; // YouTube re-renders the title area as it navigates

export class QueueButton {
  /** @param {{ onToggle(song: { id: string, title: string }, queued: boolean): void }} h */
  constructor(h) {
    this.h = h;
    this.videoId = null;
    this.title = '';
    this.queued = false;
    this.el = document.createElement('button');
    this.el.type = 'button';
    this.el.className = 'kk-queue-button';
    this.el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.videoId) this.h.onToggle({ id: this.videoId, title: this.title }, this.queued);
    });
    this.timer = setInterval(() => this.#ensure(), ENSURE_MS);
  }

  /** @param {string|null} videoId the watch page's video (null: not a watch page) */
  update({ videoId, title, queued }) {
    this.videoId = videoId;
    this.title = title || '';
    this.queued = !!queued;
    this.el.textContent = this.queued ? '✓ In karaoke queue' : '+ Karaoke queue';
    this.el.title = this.queued ? 'Take this song out of the karaoke queue' : 'Sing this song next: add it to the karaoke queue';
    this.el.classList.toggle('kk-queued', this.queued);
    this.#ensure();
  }

  #ensure() {
    if (!this.videoId) { this.el.remove(); return; }
    const host = document.querySelector('ytd-watch-metadata #title');
    if (host && this.el.parentElement !== host) host.appendChild(this.el);
  }
}
