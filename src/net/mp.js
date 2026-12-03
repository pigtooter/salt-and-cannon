// Multiplayer glue between the game (src/game.js) and the PeerJS session.
// Milestone 1: captains host or join a sea by room code and see each other's
// ships sail. Each peer still runs its own AI ships and combat (see
// docs/MULTIPLAYER.md, milestone 2 onward).

import { NetSession } from './session.js';
import { InterpBuffer } from './interp.js';
import { MSG, SNAPSHOT_HZ, PLAYER_STATE_HZ, INTERP_DELAY_MS, packCaptain, unpackCaptain } from './protocol.js';

const NAME_KEY = 'sc-captain';
const STALE_MS = 4000;

let api = null;          // hooks handed over by game.js
let session = null;
let sendT = 0, badgeT = 0;
const remotes = new Map(); // captainId -> {buf, ship, label, name, seen, sank}
const latest = new Map();  // host only: captainId -> packed state, relayed in snapshots

/** Where to find the PeerJS signaling server. Defaults to PeerJS's free cloud broker.
 *  Override for local testing with ?peer=localhost:9000 or VITE_PEER_HOST/PORT/PATH/SECURE. */
export function peerOptions() {
  const env = import.meta.env || {};
  const q = new URLSearchParams(location.search).get('peer');
  if (q) {
    const [host, port] = q.split(':');
    return { host, port: +port || 9000, path: '/', secure: location.protocol === 'https:' && host !== 'localhost', debug: 1 };
  }
  if (env.VITE_PEER_HOST) {
    return { host: env.VITE_PEER_HOST, port: +env.VITE_PEER_PORT || 443, path: env.VITE_PEER_PATH || '/', secure: env.VITE_PEER_SECURE !== 'false', debug: 1 };
  }
  return { debug: 1 };
}

/** Where a brand-new voyage starts: captains line up abreast instead of on top of each other. */
export function spawnPoint() {
  const id = session && session.online ? session.myId || 0 : 0;
  const k = Math.ceil(id / 2) * (id % 2 ? 1 : -1);
  return { x: k * 18, z: 0 };
}

export function attach(hooks) {
  api = hooks;
  const $ = api.$;
  const nameIn = $('capName');
  try { nameIn.value = localStorage.getItem(NAME_KEY) || ''; } catch (e) {}
  nameIn.addEventListener('change', () => { try { localStorage.setItem(NAME_KEY, nameIn.value.trim()); } catch (e) {} });
  const roomIn = $('roomIn');
  roomIn.addEventListener('input', () => { roomIn.value = roomIn.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  roomIn.addEventListener('keydown', e => { if (e.key === 'Enter') $('joinBtn').click(); });
  $('hostBtn').addEventListener('click', hostSea);
  $('joinBtn').addEventListener('click', joinSea);
  $('leaveBtn').addEventListener('click', () => { leaveSea(); msg('You left the sea.'); });
  addEventListener('beforeunload', () => session && session.leave());
  // Open the panel straight to a room from a shared link: ?room=ABCDE
  const room = new URLSearchParams(location.search).get('room');
  if (room) { $('crew').open = true; roomIn.value = room.toUpperCase().slice(0, 5); }
}

// ---------- lobby ----------
const myName = () => (api.$('capName').value.trim() || 'Captain').slice(0, 24);
function msg(html) { api.$('netMsg').innerHTML = html; }
function setBusy(b) { for (const id of ['hostBtn', 'joinBtn', 'roomIn', 'capName']) api.$(id).disabled = b; }
function setOnline(on) {
  setBusy(on);
  api.$('leaveBtn').hidden = !on;
  api.$('netBadge').hidden = !on;
}

async function hostSea() {
  const name = myName();
  try { localStorage.setItem(NAME_KEY, name); } catch (e) {}
  setBusy(true); msg('Raising the flag…');
  session = new NetSession({ peerOptions: peerOptions() });
  wireSession();
  try {
    const code = await session.host({ name });
    setOnline(true);
    msg(`Room <b>${code}</b>. Give this code to your crew, then set sail.`);
  } catch (err) {
    session = null; setBusy(false);
    msg(`Couldn't open a sea: ${friendly(err)}`);
  }
}

async function joinSea() {
  const code = api.$('roomIn').value.trim().toUpperCase();
  if (code.length !== 5) { msg('Room codes are five letters and numbers.'); return; }
  const name = myName();
  try { localStorage.setItem(NAME_KEY, name); } catch (e) {}
  setBusy(true); msg('Rowing over…');
  session = new NetSession({ peerOptions: peerOptions() });
  wireSession();
  const timeout = setTimeout(() => { if (session && !session.isConnected) { leaveSea(); msg('No answer from that sea. Check the code and try again.'); } }, 15000);
  try {
    const w = await session.join(code, { name });
    clearTimeout(timeout);
    if (typeof w.t === 'number') api.G.t = w.t;
    setOnline(true);
    const n = session.roster.length;
    msg(`Aboard room <b>${code}</b> with ${n - 1} other ${n - 1 === 1 ? 'captain' : 'captains'}. Set sail when ready.`);
  } catch (err) {
    clearTimeout(timeout);
    if (session) { session.leave(); session = null; }
    setBusy(false);
    msg(`Couldn't join: ${friendly(err)}`);
  }
}

function leaveSea() {
  if (session) session.leave();
  session = null;
  for (const id of [...remotes.keys()]) dropRemote(id);
  latest.clear();
  setOnline(false);
}

function friendly(err) {
  const t = err && err.type;
  if (t === 'peer-unavailable') return 'no sea with that code.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error') return 'the matchmaking server is unreachable.';
  if (t === 'browser-incompatible') return 'this browser does not support peer-to-peer play.';
  return (err && err.message) || 'unknown error.';
}

function nameOf(id) { const r = session && session.roster.find(c => c.id === id); return r ? r.name : 'Captain'; }

function wireSession() {
  const s = session;
  s.on('join', (id, hello) => {
    s.welcome(id, { t: api.G.t });
    if (api.G.running) api.toast(`Captain ${hello.name || 'someone'} has joined your sea.`, 3);
  });
  s.on('leave', id => {
    if (api.G.running) api.toast(`Captain ${remotes.get(id)?.name || nameOf(id)} has left.`, 2.6);
    dropRemote(id); latest.delete(id);
  });
  s.on('roster', () => { for (const [id, r] of remotes) setName(r, nameOf(id)); });
  s.on('disconnected', () => {
    leaveSea();
    msg('The host left. Your voyage carries on alone.');
    if (api.G.running) api.toast('The host has left. You sail alone again.', 3);
  });
  s.on(MSG.STATE, (from, m) => { // host receives a client's ship
    if (s !== session) return;
    if (!Array.isArray(m.c)) return;
    m.c[0] = from; // never trust the sender's id
    latest.set(from, m.c);
    pushRemote(from, m.c);
  });
  s.on(MSG.SNAPSHOT, (_from, m) => { // client receives the host's view of every captain
    if (s !== session) return; // late message from a session we already left
    syncClock(s, m.t);
    for (const c of m.caps || []) {
      if (c[0] === s.myId) continue;
      pushRemote(c[0], c);
    }
  });
}

function syncClock(s, hostT) {
  if (typeof hostT !== 'number') return;
  const est = hostT + (s.rtt || 0) / 2000;
  const d = est - api.G.t;
  if (Math.abs(d) > 1) api.G.t = est; else api.G.t += d * 0.1;
}

// ---------- remote captains ----------
function pushRemote(id, packed) {
  let r = remotes.get(id);
  if (!r) { r = { buf: new InterpBuffer(), ship: null, label: null, name: nameOf(id), seen: 0, sank: false }; remotes.set(id, r); }
  r.seen = performance.now();
  r.buf.push(r.seen, unpackCaptain(packed));
}

function dropRemote(id) {
  const r = remotes.get(id); if (!r) return;
  if (r.ship) { api.removeShip(r.ship); r.ship = null; }
  remotes.delete(id);
}

function makeLabel(text) {
  const { THREE } = api;
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const tex = new THREE.CanvasTexture(cv);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  spr.scale.set(12, 3, 1); spr.position.set(0, 19.5, 0); spr.renderOrder = 20;
  spr.userData.draw = t => {
    const c = cv.getContext('2d'); c.clearRect(0, 0, 256, 64);
    c.font = '700 30px "IM Fell English SC", Georgia, serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineWidth = 6; c.strokeStyle = 'rgba(21,15,10,.85)'; c.strokeText(t, 128, 32);
    c.fillStyle = '#f2e5c4'; c.fillText(t, 128, 32); tex.needsUpdate = true;
  };
  spr.userData.draw(text);
  return spr;
}
function setName(r, name) { if (r.name === name) return; r.name = name; if (r.label) r.label.userData.draw(name); }

export function update(dt) {
  if (!api) return;
  const { G } = api;
  const now = performance.now();

  if (session && session.online) {
    sendT -= dt;
    if (sendT <= 0) {
      const p = G.player, mine = G.running && !G.over && p;
      if (session.isHost) {
        sendT = 1 / SNAPSHOT_HZ;
        const caps = [...latest.values()];
        if (mine) caps.push(packCaptain(0, p, { docked: !!G.docked, disguised: G.disguise }));
        if (session.conns.size) session.send({ type: MSG.SNAPSHOT, t: G.t, caps });
      } else if (session.isConnected) {
        sendT = 1 / PLAYER_STATE_HZ;
        if (mine) session.send({ type: MSG.STATE, c: packCaptain(session.myId, p, { docked: !!G.docked, disguised: G.disguise }) });
      }
    }
    badgeT -= dt;
    if (badgeT <= 0) {
      badgeT = 0.5;
      const n = session.roster.length;
      api.$('netBadge').textContent = `Room ${session.roomCode} · ${n} ${n === 1 ? 'captain' : 'captains'}${session.isHost ? '' : ` · ${Math.round(session.rtt)} ms`}`;
    }
  }

  for (const [id, r] of remotes) {
    if (now - r.seen > STALE_MS) { dropRemote(id); latest.delete(id); continue; }
    const st = r.buf.sample(now - INTERP_DELAY_MS);
    if (!st) continue;
    if (st.sinking) {
      if (!r.sank) { r.sank = true; if (G.running) api.toast(`Captain ${r.name}'s ship has gone down.`, 3); }
      if (r.ship) { api.removeShip(r.ship); r.ship = null; }
      continue;
    }
    if (!r.ship) {
      r.ship = api.makeShip('player', st.x, st.z, st.h);
      r.label = makeLabel(r.name);
      r.ship.mesh.group.add(r.label);
      r.sank = false;
    }
    const s = r.ship;
    s.x = st.x; s.z = st.z; s.h = st.h; s.speed = st.speed; s.sailFrac = st.sailFrac; s.turn = st.turn;
    api.poseShip(s, dt);
    api.shipFx(s, dt, false);
  }
}

/** Draws other captains on the chart. mp maps world x,z to chart pixels. */
export function drawMap(c, mp) {
  if (!remotes.size) return;
  const R = 118;
  for (const r of remotes.values()) {
    if (!r.ship) continue;
    let [x, y] = mp(r.ship.x, r.ship.z);
    const d = Math.hypot(x - R, y - R);
    if (d > R - 9) { x = R + (x - R) / d * (R - 9); y = R + (y - R) / d * (R - 9); }
    c.save(); c.translate(x, y); c.rotate(Math.atan2(-Math.cos(r.ship.h), -Math.sin(r.ship.h)));
    c.fillStyle = '#7fd1c7'; c.strokeStyle = '#15100b'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(9, 0); c.lineTo(-6, -5.5); c.lineTo(-3, 0); c.lineTo(-6, 5.5); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }
}

// For tests and debugging in the console.
export const _debug = { get session() { return session; }, get api() { return api; }, remotes };
if (typeof window !== 'undefined') window.__scNet = _debug;
