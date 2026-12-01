# Salt & Cannon

A low-poly 3D pirate sailing game set in the age of Drake, built with three.js for phone and desktop browsers.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173 (also on your LAN, for phone testing)
npm test
npm run itch       # builds dist/ and zips it as salt-and-cannon-itch.zip for itch.io
```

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
