# OLD MAID // live (static site, no server)
Everything runs in the browsers. The host's browser is the game referee. Players connect through a free public MQTT broker (signaling + fallback) and then talk to each other directly over WebRTC (video, audio, and a fast game channel).
Test locally: open a terminal in this folder and run `npx serve public` (or `python3 -m http.server -d public`), then open http://localhost:3000 (or :8000) in two tabs.
Go live: drag the `public` folder onto Netlify Drop (app.netlify.com/drop) or Vercel Drop (vercel.com/drop), or push it to GitHub Pages.
Swap the Old Maid card photo by replacing public/oldmaid.png.

## How the networking works (public/net.js + the "network" block in index.html)
- **Video mesh:** one WebRTC connection per pair of players. For each pair exactly one side (the larger id) makes the offer, so two people can never call each other at the same moment. Offers are re-sent until answered, and a link that fails, stalls or disconnects is rebuilt automatically. Tiles show CONNECTING / RECONNECTING / RETRYING instead of a silent black screen.
- **Game state:** the host sends numbered snapshots. Over the direct channel when it is open (fastest), over the broker otherwise. A client ignores anything older than what it already shows. Every second the host announces the current snapshot number and every client reports the one it holds, so a lost message is repaired within about a second instead of leaving screens different forever.
- **Player actions:** each is numbered, acknowledged by the host, and re-sent until acknowledged. The host runs each exactly once, even if it arrives twice.
- **Presence:** a player is "reconnecting" only after 7 seconds of silence and comes back the moment they speak again. A refresh puts you back in the same room, same seat, same hand.
- Face-tracking boxes go straight between players on the direct channel, not through the public broker.

## If someone still sees black video
That is almost always a network that blocks direct connections (mobile data, college wifi, some home routers). The fix is a TURN relay. The game keeps working without video, but for video on every network: create a free account at metered.ca, copy the credentials URL it gives you, and paste it into `TURN_URL` near the top of the script in `public/index.html`.

## Config (optional)
Before the page's scripts, `window.OM_CONFIG = {broker: 'wss://your-broker/mqtt', ice: [...], debug: true}` overrides the MQTT broker, ICE servers, or turns on `[net]` console logging.
