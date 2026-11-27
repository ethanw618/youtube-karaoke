# Phone queue relay

With this deployed, phones join the karaoke's phone queue with nothing installed on the karaoke
computer: the extension hosts the room itself. This small Cloudflare Worker:

- serves the phone page at `/r/<room>` (the QR code's link; the room's secret is after the `#`,
  which browsers never send to a server), and
- introduces each phone to the karaoke computer (`/ws/<room>`, WebRTC offers and answers). After
  that they talk directly over the room's Wi-Fi: songs, searches and controls never pass through
  here, and a phone must show the extension the room's secret before it's answered.

It runs on Cloudflare's free plan (one Durable Object per room, sleeping while idle).

## Deploy (once)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and Node.js 18+.

```sh
cd relay
npx wrangler login     # opens the browser to sign in to Cloudflare
npx wrangler deploy    # prints the address, e.g. https://youtube-karaoke-relay.<you>.workers.dev
```

Then put that address in `src/shared/relay-config.js` (`RELAY_URL`), reload the extension, and the
panel's **📱 Start phone queue** uses it. To try another relay without changing the code, run
`chrome.storage.local.set({ relayUrl: 'https://…' })` in the extension's service-worker console
(`''` turns the relay off: phones then use the local server, `party/`).

## Try it locally

`node dev/relay-standin.mjs` runs the same room rules (`room.js`) on this computer and serves
`dev/party-relay-check.html`, which hosts a room with the extension's own code: open the phone link
it shows in another tab.
