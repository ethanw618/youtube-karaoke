// The phone queue's relay (relay/, deployed to Cloudflare: relay/README.md). With it set, phones
// need nothing installed: the extension hosts the room. Empty: phones use the local server
// (party/, set up once with party/install.mjs). A different one can be set in the service worker's
// console: chrome.storage.local.set({ relayUrl: 'https://…' }) ('' to turn it off).
export const RELAY_URL = 'https://youtube-karaoke-relay.yinkaraoke.workers.dev';
