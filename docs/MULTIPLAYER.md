# Multiplayer plan: shared open sea, peer-to-peer

## Goal

Up to 6 captains share one sea with the AI merchants, navy and treasure galleons. Captains can sail together, split a prize, or turn their guns on each other. One player hosts from their browser and the others join with a five-letter room code. There is no server to pay for, and the game still ships as a static build on itch.io.

## The constraint to keep in mind

With peer-to-peer, **the sea exists only while the host is playing**. If the host leaves, the session ends. That works well for play sessions with friends. A persistent world that keeps running when everyone logs off would need a dedicated server. The design below keeps the host logic in one place (`HostSim`), so it can be moved into a Node server later without rewriting the game.

## Topology and authority

Star topology: every client connects only to the host, using WebRTC data channels through PeerJS. The PeerJS broker handles signaling only.

| Thing | Who decides |
|---|---|
| Your own ship's position, heading, sail | Your client. It feels instant on a phone. The host clamps impossible speed or teleporting. |
| AI ships (spawning, steering, surrender) | Host |
| Cannonballs, hits, damage, sinking | Host. Clients draw their own shots right away for feel, but only the host's hit events change hulls. |
| Wind, storms, day/night | Host |
| Map, islands, ports | Nobody. They're generated from fixed seeds (`mulberry(1717)` and friends), so every peer builds the same world. |
| Gold, hold, crew, stores, upgrades, ship's log dilemmas | Each captain's own client. That is their personal voyage and save. |
| Port market prices (glut) | Host, so that dumping cargo affects everyone |
| Prizes | Host awards the prize to whoever boards first. Splitting with a fleet is a later feature. |

## Network budget

- Client to host: own-ship state at 15 Hz, plus fire events. Roughly 1 KB/s.
- Host to clients: a snapshot at 12 Hz with every ship in range (packed arrays, see `protocol.js`) and live cannonballs. Roughly 3–6 KB/s per client with 6 captains and 10 AI ships.
- Remote ships render 150 ms in the past, interpolated (`interp.js`).

## Milestones

**0. Untangle the game module.** `src/game.js` is the original 1,900-line closure. Split it along its existing section headers (ocean, ships, firing, simulation, HUD, voyage, events) into modules that share one `G` state object. The goal is to separate **sim** (pure state updates) from **view** (three.js meshes, HUD). This is the biggest task and makes everything after it easier.

**1. Two ships on one sea. ✅ Done (Dec 2026).** Add Host and Join buttons to the title screen. Each client sends `STATE`, the host relays it, and remote captains appear as ships with their own flag color. No combat yet. This tests NAT traversal on real phones.

**2. Host-run world. ✅ Done (Dec 2026).** Move AI ship spawning and steering into `HostSim`, and broadcast `SNAPSHOT`. Clients stop running their own AI and render the host's AI ships. Spawning becomes per-captain: each captain gets their own merchants and navy, centered on them, with a global cap.

**3. Combat. ✅ Co-op against AI done (Dec 2026).** Clients send `FIRE` and the host simulates the balls and sends `EVT hit/sink/surrender`. AI ships target the nearest captain. Notoriety stays per captain, so El Draque hunters go after the right player.

**4. Captain vs captain. ✅ Done (Dec 2026), as a host setting instead of the black flag.** PvP is opt-in. Flying the black flag (the existing false-colors toggle, reversed) marks you as hostile. Sinking another captain sends their loot to the sea as crates. Permadeath is unchanged.

**5. Fleet play.** Shared prize splits, a fleet mode where hunters chase whoever has the highest notoriety in the group, and convoy escorts.

**6. Hardening.** Host migration (the oldest client takes over `HostSim` from the last snapshot), a TURN server for players on strict cellular NATs, and reconnect after a dropped connection.

## Status: milestone 1

- **Sail with friends** on the title screen: enter a name, then Host a sea (you get a five-letter room code) or type a code and Join. A link with `?room=ABCDE` opens the panel with the code filled in.
- Clients send their ship 15×/s. The host relays every captain 12×/s and keeps everyone's wind in step by syncing the game clock.
- Other captains appear as ships with name labels and wakes, and as teal arrows on the chart. New voyages start abreast, 18 m apart.
- Captains who leave, or whose phone goes silent for about 8 seconds, are removed. If the host leaves, everyone keeps sailing solo.

## Status: milestones 2 and 3 (co-op)

- **The host runs every AI ship.** Merchants and navy spawn around every captain (two extra ships per joined captain, up to six), despawn only when far from all captains, and hunt whichever captain is nearest. Spawn pressure follows the most notorious captain.
- **Clients mirror the host's ships.** They appear in each client's `G.enemies` as *puppets* (`e.puppet`), posed from 12 Hz snapshots with interpolation, so markers, minimap, boarding and kegs all work against them unchanged.
- **Shots are shared.** Every broadside and bow shot is broadcast and replayed on every screen. Replayed captain shots are cosmetic (`owner:'remote'`). AI broadsides are replayed as real enemy fire on each client, so each client resolves hits on its own ship.
- **Hits go to the host.** When a client's ball, keg or fireship hits a puppet, the client sends `HIT` and the host applies `damage()`. If that sinks her or makes her strike, the host sends `EVT` crediting that captain: they get the toast, the doubloons, the floating cargo and the notoriety, and the host gets nothing.
- **Prizes.** Any captain can board a ship that struck. The boarder sends `PRIZE` (burn, release or fireship) and the host applies it. If two captains board the same ship at once, both get the plunder screen, but only the first result counts on the host.
- If the host is sitting on the title screen, the world keeps running for the others. If the host leaves, each captain's mirrored ships become their own and their voyage carries on solo.

`test/e2e_coop.py` checks all of this with two headless captains.

## Status: shared world and captain vs captain

- **Storms.** The host's weather (`G.wx` phase and timer) rides along in every snapshot. Clients follow it and never start or end a storm on their own, so everyone gets the same warning, the same squall and the same clearing.
- **Crates.** Each crate has a global id. Whoever's sinking spawns it broadcasts it, and every pickup broadcasts how many units are left, so a crate vanishes for everyone once someone takes it all. If two captains grab the same crate in the same instant, both get it.
- **Powder kegs.** Kegs show up on every screen. The keg's owner decides when it goes off (enemy or, with fighting on, another captain within 10.5 m, or the fuse runs out) and broadcasts it. Every screen plays the blast, and each captain applies the damage to their own ship.
- **Quest ships.** When a client starts a quest (treasure galleon and escort, the Swallow and her pursuers), the ships are handed to the host (`SPAWN` then `SPAWNED`) and become ordinary world ships that everyone sees, fights and can board. The quest itself stays with the captain who started it: their chart marker, their Swallow reward. The Swallow follows her own captain, her shots are credited to that captain, and the navy will engage any Swallow nearer than its captain.
- **Captain vs captain.** "Captains can fire on each other" on the lobby panel, on by default. The host's setting is the room's and can be changed mid-voyage. Each captain's screen decides whether another captain's ball or keg hit them (the view the victim saw wins). A captain sunk within 20 s of being hit by another captain credits that captain with half their purse and a point of notoriety, and everyone hears about it.

`test/e2e_shared.py` checks storms, quest ships, crates, kegs, broadsides with fighting on and off, and the sinking credit.

### Testing locally

```bash
npm run build && npm run peer     # local signaling server on :9000
npx vite preview --host           # second terminal
```

Open `http://localhost:4173/?peer=localhost:9000` in two browser windows, or on phones use your PC's LAN IP for both the page and `?peer=`. `test/e2e_multiplayer.py` automates this with two headless Chromium captains. Without `?peer=`, the game uses PeerJS's free public broker, which is what the itch.io build does.

## Open questions

- Does the ship's log (dilemmas and events) pause the world for everyone? Proposal: never pause in multiplayer. A dilemma card shows up while your ship holds course with sails at their current setting.
- Does the day counter and stores clock run per captain, or follow the host? Proposal: follow the host's clock so that scurvy pressure is shared.
- How do itch.io players find each other without a lobby? Room codes to start, and a public lobby would need a small server.
