# Salt & Cannon

A low-poly 3D pirate sailing game set in the age of Drake, built with three.js for phone and desktop browsers.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173 (also on your LAN, for phone testing)
npm test
npm run itch       # builds dist/ and zips it as salt-and-cannon-itch.zip for itch.io
npm run deploy     # builds and pushes straight to itch.io with butler
npm run peer       # local PeerJS server for multiplayer testing (see docs/MULTIPLAYER.md)
```

## Publishing to itch.io

Every push to `main` on GitHub builds the game and uploads it to itch.io (`.github/workflows/itch.yml`). One-time setup:

1. Generate an API key at https://itch.io/user/settings/api-keys.
2. In the GitHub repo, go to Settings > Secrets and variables > Actions. Add a secret `BUTLER_API_KEY` with that key, and a variable `ITCH_TARGET` set to `yourname/salt-and-cannon`.
3. After the first push, open the game's Edit page on itch.io once and tick **This file will be played in the browser** on the `html` upload. Later pushes replace it in place and keep that setting.

To deploy from your PC instead: install butler, run `butler login` once, put `ITCH_TARGET=yourname/salt-and-cannon` in `.env.local`, then `npm run deploy`.

## Layout

```
index.html          markup: HUD, overlays, port screen
src/style.css
src/main.js         entry point
src/game.js         the game (still one big module; split planned)
src/net/            multiplayer: protocol, PeerJS session, snapshot interpolation
docs/MULTIPLAYER.md design and milestones for the shared open sea
original.html       the single-file artifact build this repo started from
```

## Controls

Keyboard: A/D steer · W/S sail · hold Q/E to aim, release to fire · Space bow guns · X keg · C false colors · F dock or land · 1–3 to choose.
Touch: wheel to steer, ▲/▼ for sail, hold Port/Starboard to aim.
