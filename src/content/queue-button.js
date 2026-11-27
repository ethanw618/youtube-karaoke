// "+ Karaoke queue" and "Play next" under the video title on every YouTube watch page (any tab,
// karaoke on or off): adds the video to the song queue (or takes it out again), or puts it first.

const ENSURE_MS = 1000; // YouTube re-renders the title area as it navigates

export class QueueButton {
  /**
   * @param {{ onToggle(song: { id: string, title: string }, queued: boolean): void,
   *           onPlayNext(song: { id: string, title: string }): void }} h
   */
  constructor(h) {
    this.h = h;
    this.videoId = null;
    this.title = '';
    this.queued = false;
    this.el = document.createElement('span');
    this.el.className = 'kk-queue-buttons';
    this.add = this.#button('kk-queue-button', () => this.h.onToggle(this.#song(), this.queued));
    this.next = this.#button('kk-queue-button kk-play-next', () => this.h.onPlayNext?.(this.#song()));
    this.el.append(this.add, this.next);
    this.timer = setInterval(() => this.#ensure(), ENSURE_MS);
  }

  #song() { return { id: this.videoId, title: this.title }; }

  #button(cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.videoId) onClick();
    });
    return b;
  }

  /** @param {{ videoId: string|null, title?: string, queued: boolean, first?: boolean }} s
   *   videoId null: not a watch page; first: it's the next song already */
  update({ videoId, title, queued, first = false }) {
    this.videoId = videoId;
    this.title = title || '';
    this.queued = !!queued;
    this.add.textContent = this.queued ? '✓ In karaoke queue' : '+ Karaoke queue';
    this.add.title = this.queued ? 'Take this song out of the karaoke queue' : 'Sing this song: add it to the end of the karaoke queue';
    this.add.classList.toggle('kk-queued', this.queued);
    this.next.textContent = first ? '✓ Plays next' : '⤒ Play next'; // (⏭ is Skip, in the panel)
    this.next.title = first ? 'This song is next in the karaoke queue' : 'Sing this song next: put it first in the karaoke queue';
    this.next.disabled = first;
    this.next.classList.toggle('kk-queued', first);
    this.#ensure();
  }

  #ensure() {
    if (!this.videoId) { this.el.remove(); return; }
    const host = document.querySelector('ytd-watch-metadata #title');
    if (host && this.el.parentElement !== host) host.appendChild(this.el);
  }
}
