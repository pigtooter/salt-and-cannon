// Multiplayer glue between the game (src/game.js) and the PeerJS session.
// Milestone 1: captains host or join a sea by room code and see each other's ships.
// Milestone 2/3: the host runs every AI ship. Clients see them as "puppets" posed
// from snapshots, everyone sees everyone's shots, a client's hits are applied by
// the host, and sinkings and surrenders are credited to the captain who earned them.

import { NetSession } from './session.js';
import { InterpBuffer } from './interp.js';
import { MSG, SNAPSHOT_HZ, PLAYER_STATE_HZ, INTERP_DELAY_MS, packCaptain, unpackCaptain, packShip, unpackShip } from './protocol.js';

const NAME_KEY = 'sc-captain';
const STALE_MS = 4000;

let api = null;          // hooks handed over by game.js
let session = null;
let sendT = 0, badgeT = 0;
const remotes = new Map(); // captainId -> {buf, ship, label, name, seen, sank}
const latest = new Map();  // host only: captainId -> packed state, relayed in snapshots
const notoriety = new Map(); // host only: captainId -> notoriety, for spawn pressure
const puppets = new Map();   // client only: world ship netId -> ship in G.enemies
const gone = new Set();      // client only: netIds already sunk and removed here
let nextNetId = 1;           // host only
let credit = null;           // host only: captain id whose hit is being applied right now
let pvpOn = true;            // room setting chosen by the host
let idSeq = 0;               // for crate/keg/quest-ship ids
const pendingShare = new Map(); // client: tmp id -> ship waiting for a world id
let lastHit = null;          // {by, t} the last captain who hurt us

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
  const pvpChk = $('pvpChk');
  try { const v = localStorage.getItem('sc-pvp'); if (v != null) pvpChk.checked = v === '1'; } catch (e) {}
  pvpChk.addEventListener('change', () => {
    try { localStorage.setItem('sc-pvp', pvpChk.checked ? '1' : '0'); } catch (e) {}
    if (isHost()) { pvpOn = pvpChk.checked; session.send({ type: MSG.EVENT, e: 'rules', pvp: pvpOn }); }
  });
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
function rulesText() { return pvpOn ? 'Captains can fire on each other.' : 'Captains\' shots pass harmlessly through each other.'; }
function setOnline(on) {
  setBusy(on);
  api.$('pvpChk').disabled = on && !(session && session.isHost);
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
    pvpOn = api.$('pvpChk').checked;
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
    pvpOn = w.pvp !== false; api.$('pvpChk').checked = pvpOn;
    setOnline(true);
    const n = session.roster.length;
    msg(`Aboard room <b>${code}</b> with ${n - 1} other ${n - 1 === 1 ? 'captain' : 'captains'}. ${rulesText()} Set sail when ready.`);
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
  latest.clear(); notoriety.clear();
  // world ships we were mirroring become ordinary local ships again
  for (const e of puppets.values()) { e.puppet = false; e.buf = null; }
  puppets.clear(); gone.clear();
  setOnline(false);
  for (const e of pendingShare.values()) delete e.tmpId;
  pendingShare.clear(); lastHit = null;
  // kegs from other captains would never go off now
  for (const k of [...api.G.kegList]) if (k.remote) api.remoteKegBoom(k.kid);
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
    s.welcome(id, { t: api.G.t, pvp: pvpOn });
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
    if (typeof m.n === 'number') notoriety.set(from, m.n);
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
    if (Array.isArray(m.ships)) applyWorld(m.ships);
    if (Array.isArray(m.wx)) applyWeather(m.wx);
  });
  // Messages any captain may send. The host relays them to everyone else.
  const RELAY = [MSG.CRATE, MSG.TAKE, MSG.KEG, MSG.BOOM, MSG.CAPSUNK];
  for (const type of RELAY) s.on(type, (from, m) => {
    if (s !== session) return;
    if (s.isHost) { m.from = from; s.send(m, from); } // stamp the real sender
    onShared(m);
  });
  s.on(MSG.SPAWN, (from, m) => { // host: a client hands us a quest ship
    if (s !== session || !s.isHost) return;
    const kinds = ['galleon', 'navy', 'ally', 'merchant'];
    if (!kinds.includes(m.kind)) return;
    const e = api.makeShip(m.kind, +m.x || 0, +m.z || 0, +m.h || 0);
    e.speed = +m.speed || 0; e.quest = !!m.quest; e.ownerCap = from; e.netId = nextNetId++;
    api.G.enemies.push(e);
    s.sendTo(from, { type: MSG.SPAWNED, tmp: m.tmp, id: e.netId });
  });
  s.on(MSG.SPAWNED, (_from, m) => { // client: our quest ship now lives on the host
    if (s !== session) return;
    const e = pendingShare.get(m.tmp); pendingShare.delete(m.tmp);
    if (!e || !api.G.enemies.includes(e)) return;
    delete e.tmpId;
    e.puppet = true; e.netId = m.id; e.buf = new InterpBuffer(); e.seen = performance.now();
    puppets.set(m.id, e);
  });
  s.on(MSG.FIRE, (from, m) => {
    if (s !== session) return;
    if (m.w != null) { // an AI ship fired (host -> clients)
      const e = puppets.get(m.w);
      if (e && !e.sinking) { api.remoteFire(e, m.side, false); api.G.lastCombat = api.G.t; }
      return;
    }
    const cid = s.isHost ? from : m.c;   // a captain fired
    if (s.isHost) s.send({ ...m, c: from }, from);
    const r = remotes.get(cid);
    if (!r || !r.ship) return;
    r.ship.guns = Math.max(1, Math.min(8, m.guns | 0 || 3));
    if (m.side === 'bow') api.remoteBow(r.ship); else api.remoteFire(r.ship, m.side, !!m.sur);
  });
  s.on(MSG.HIT, (from, m) => { // host: a client's shot landed on one of our ships
    if (s !== session || !s.isHost) return;
    const e = api.G.enemies.find(x => x.netId === m.id);
    if (!e || e.sinking) return;
    const amt = Math.max(0, Math.min(60, +m.amt || 0));
    credit = from;
    try { api.damage(e, amt, +m.x || e.x, +m.y || e.y + 1.5, +m.z || e.z, !!m.sur); } finally { credit = null; }
  });
  s.on(MSG.PRIZE, (from, m) => { // host: a client boarded one of our ships
    if (s !== session || !s.isHost) return;
    const e = api.G.enemies.find(x => x.netId === m.id);
    if (!e || e.sinking || e.released) return;
    if (!e.struck && !(m.o === 'release' && e.ownerCap === from)) return; // someone else got her first
    if (e === api.G.galleon) api.G.galleon = null;
    if (m.o === 'burn') { e.coin = 0; e.cargo = {}; e.sinking = 0.001; }
    else if (m.o === 'release') { e.coin = 0; e.cargo = {}; e.released = true; }
    else if (m.o === 'fireship') { e.struck = false; e.fireship = true; e.burn = 0; e.maxSpeed = 14; e.sailFrac = 1; e.coin = 0; e.cargo = {}; }
  });
  s.on(MSG.EVENT, (_from, m) => { // client: world news from the host
    if (s !== session) return;
    if (m.e === 'rules') { pvpOn = !!m.pvp; api.$('pvpChk').checked = pvpOn; if (api.G.running) api.toast(rulesText(), 2.6); return; }
    const e = puppets.get(m.id);
    if (m.e === 'sunk') {
      if (!e || e.sinking) return;
      const ours = m.by === s.myId || (e.kind === 'ally' && e === api.G.ally); // our shot, or our Swallow lost
      if (ours) { e.puppet = false; api.sinkShip(e, false); e.puppet = true; } // our gold and notoriety
      else e.sinking = 0.001;
    } else if (m.e === 'struck' && e && m.by === s.myId) {
      api.toast(({ navy: 'The navy frigate', merchant: 'The merchant', galleon: 'The treasure galleon' }[e.kind] || 'She') +
        (m.sur ? ' is caught with her guns cold and strikes at once!' : ' strikes her colors.') + ' Come alongside slowly to board.', 3.4);
    }
  });
}

function syncClock(s, hostT) {
  if (typeof hostT !== 'number') return;
  const est = hostT + (s.rtt || 0) / 2000;
  const G = api.G, d = est - G.t;
  const step = Math.abs(d) > 1 ? d : d * 0.1;
  G.t += step;
  // Anything scheduled on the game clock moves with it, or queued guns would
  // hang (clock pulled back) or fire all at once (clock pushed forward).
  for (const q of G.pending) q.at += step;
  if (G.lastCombat != null) G.lastCombat += step;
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
        const ships = [];
        for (const e of G.enemies) { if (e.netId == null) e.netId = nextNetId++; ships.push(packShip(e)); }
        if (session.conns.size) session.send({ type: MSG.SNAPSHOT, t: G.t, caps, ships, wx: [G.wx.phase, Math.round(G.wx.t * 10) / 10] });
      } else if (session.isConnected) {
        sendT = 1 / PLAYER_STATE_HZ;
        if (mine) session.send({ type: MSG.STATE, c: packCaptain(session.myId, p, { docked: !!G.docked, disguised: G.disguise }), n: G.notoriety });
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
      r.ship.remote = true; r.ship.capId = id;
      r.label = makeLabel(r.name);
      r.ship.mesh.group.add(r.label);
      r.sank = false;
    }
    const s = r.ship;
    r.docked = st.docked; r.disguised = st.disguised; s.hull = st.hullFrac * s.maxHull;
    s.x = st.x; s.z = st.z; s.h = st.h; s.speed = st.speed; s.sailFrac = st.sailFrac; s.turn = st.turn;
    api.poseShip(s, dt);
    api.shipFx(s, dt, false);
  }
}

// ---------- world ships ----------
const online = () => !!(session && session.online);
export const isHost = () => online() && session.isHost;
export const isClient = () => online() && !session.isHost && !!session.isConnected;
export const hostingOthers = () => isHost() && [...remotes.values()].some(r => r.ship);

/** Host: every captain the AI may hunt, with what the AI needs to know about them. */
function captains() {
  const G = api.G, out = [];
  if (G.running && !G.over && G.player) out.push({ s: G.player, me: true });
  for (const r of remotes.values()) if (r.ship && !r.ship.sinking) out.push({ s: r.ship, me: false, docked: r.docked, disguised: r.disguised });
  return out;
}
const portSafe = s => { const [, d] = api.nearestPort(s.x, s.z); return d < 115; };

/** Host: the captain an AI ship should go after (nearest), or null to use the local player as before. */
export function aiTarget(e) {
  if (!hostingOthers()) return null;
  if (e.kind === 'ally') { // the Swallow sticks with the captain whose quest she is
    if (e.ownerCap == null || e.ownerCap === 0) return null;
    const c = captains().find(c => !c.me && c.s.capId === e.ownerCap);
    if (c) { c.safe = portSafe(c.s); return c; }
    return null;
  }
  let best = null, bd = Infinity;
  for (const c of captains()) { const d = Math.hypot(c.s.x - e.x, c.s.z - e.z); if (d < bd) { bd = d; best = c; } }
  if (!best || best.me) return null;
  best.safe = portSafe(best.s);
  return best;
}
/** Host: a random active captain to spawn ships around. */
export function spawnCenter() {
  if (!hostingOthers()) return null;
  const c = captains(); return c.length ? c[Math.floor(Math.random() * c.length)].s : null;
}
/** Host: distance from x,z to the nearest captain (for despawning). */
export function captainDist(x, z) {
  if (!hostingOthers()) return null;
  let bd = Infinity; for (const c of captains()) bd = Math.min(bd, Math.hypot(c.s.x - x, c.s.z - z));
  return bd === Infinity ? null : bd;
}
export const extraShips = () => hostingOthers() ? Math.min(6, 2 * [...remotes.values()].filter(r => r.ship).length) : 0;
export function maxNotoriety(mine) { let n = mine; if (isHost()) for (const v of notoriety.values()) n = Math.max(n, v); return n; }

/** Called when the local captain fires. */
export function playerFired(side, sur, guns) {
  if (!online() || (!session.isHost && !session.isConnected)) return;
  session.send({ type: MSG.FIRE, c: session.myId, side, sur: !!sur, guns });
}
/** Host: an AI ship fired; clients replay it so its balls can hit them. */
export function aiFired(e, side) { if (isHost() && session.conns.size) session.send({ type: MSG.FIRE, w: e.netId, side }); }

/** Client: our shot hit a world ship. */
export function reportHit(e, amt, x, y, z, sur) {
  if (isClient()) session.send({ type: MSG.HIT, id: e.netId, amt, sur: !!sur, x, y, z });
}
/** Host: a ship struck. Returns true if a client caused it (they get the message, not us). */
export function struckBy(e, sur) {
  if (!isHost() || e.netId == null) return false;
  session.send({ type: MSG.EVENT, e: 'struck', id: e.netId, by: credit ?? 0, sur: !!sur });
  return credit != null;
}
/** Host: a ship is going down. Returns true if a client fired the last shot (rewards are theirs). */
export function claimSink(e) {
  if (!isHost() || e.netId == null) return false;
  session.send({ type: MSG.EVENT, e: 'sunk', id: e.netId, by: credit ?? 0 });
  if (credit == null) return false;
  if (e === api.G.galleon) api.G.galleon = null;
  e.coin = 0; e.cargo = {};
  return true;
}
/** Client: we boarded a world ship; tell the host what we did with her. */
export function prize(e, o) { if (isClient() && e.puppet) session.send({ type: MSG.PRIZE, id: e.netId, o }); }

function applyWorld(list) {
  const G = api.G, now = performance.now();
  for (const a of list) {
    const st = unpackShip(a);
    if (gone.has(st.netId)) continue;
    let e = puppets.get(st.netId);
    if (e && !G.enemies.includes(e)) { puppets.delete(st.netId); e = null; } // a voyage restart cleared it
    if (!e) {
      if (st.sinking) continue; // don't conjure a ship just to watch it sink
      e = api.makeShip(st.kind, st.x, st.z, st.h);
      e.puppet = true; e.netId = st.netId; e.buf = new InterpBuffer();
      G.enemies.push(e); puppets.set(st.netId, e);
    }
    e.seen = now;
    e.buf.push(now, st);
    e.hull = st.hullFrac * e.maxHull;
    const struck = st.surrendered && !st.fireship;
    if (struck !== e.struck) { e.struck = struck; e.mesh.flag.visible = !struck; }
    if (st.released) e.released = true;
    e.fireship = st.fireship;
    if (st.sinking && !e.sinking) e.sinking = 0.001;
  }
  for (const [id, e] of puppets) {
    if ((e.sinking && e.sinking > 7) || now - (e.seen || 0) > 3000) {
      api.removeShip(e); const i = G.enemies.indexOf(e); if (i >= 0) G.enemies.splice(i, 1);
      puppets.delete(id); if (e.sinking) gone.add(id);
      if (e === G.galleon) { G.galleon = null; if (!e.sinking && G.running) api.toast('The treasure galleon slipped over the horizon.', 2.8); }
      if (e === G.ally) { G.ally = null; G.allyQuest = false; }
    }
  }
}

/** Client: move a world ship to where the host says it is. */
export function posePuppet(e, dt) {
  if (e.sinking) { api.moveShip(e, dt, false); return; }
  const st = e.buf && e.buf.sample(performance.now() - INTERP_DELAY_MS);
  if (!st) return;
  e.x = st.x; e.z = st.z; e.h = st.h; e.speed = st.speed; e.sailFrac = st.sailFrac; e.turn = st.turn;
  api.poseShip(e, dt);
  api.shipFx(e, dt, false);
}

// ---------- shared things: crates, kegs, quest ships, weather, captain vs captain ----------
const myId = () => (session && session.myId) || 0;
const sendShared = m => { if (online() && (session.isHost || session.isConnected)) session.send(m); };

export const newId = () => `${myId()}.${++idSeq}.${Math.floor(Math.random() * 1e6)}`;
export const pvp = () => isHost() || isClient() ? pvpOn : false;

/** Host: run fn as if captain `cap` had done it (for an ally's shots). */
export function withCredit(cap, fn) {
  if (cap == null || cap === 0 || !isHost()) return fn();
  const prev = credit; credit = cap;
  try { return fn(); } finally { credit = prev; }
}

export function crateSpawned(c) { sendShared({ type: MSG.CRATE, cid: c.cid, x: c.x, z: c.z, id: c.id, units: c.units, vx: c.vx, vz: c.vz }); }
export function crateTaken(c) { sendShared({ type: MSG.TAKE, cid: c.cid, units: c.units }); }
export function kegDropped(k) { sendShared({ type: MSG.KEG, kid: k.kid, x: k.x, z: k.z }); }
export function kegBoom(k) { if (k.kid) sendShared({ type: MSG.BOOM, kid: k.kid }); }

function onShared(m) {
  const G = api.G;
  if (m.type === MSG.CRATE) { if (!G.crates.some(c => c.cid === m.cid)) api.spawnCrate(+m.x, +m.z, m.id, m.units | 0, m.cid, +m.vx || 0, +m.vz || 0); }
  else if (m.type === MSG.TAKE) api.setCrateUnits(m.cid, m.units | 0);
  else if (m.type === MSG.KEG) api.addRemoteKeg(m.kid, +m.x, +m.z, m.from ?? captainOfId(m.kid));
  else if (m.type === MSG.BOOM) api.remoteKegBoom(m.kid);
  else if (m.type === MSG.CAPSUNK) {
    const by = m.by, v = m.from ?? m.v;
    if (by === myId()) {
      const prize = Math.max(0, m.prize | 0);
      G.gold += prize; G.notoriety += 1;
      api.toast(`You sank Captain ${nameOf(v)}! +${prize} doubloons from her strongroom.`, 3.6);
    } else if (G.running) api.toast(`Captain ${nameOf(by)} has sunk Captain ${nameOf(v)}.`, 3.2);
  }
}
const captainOfId = id => +String(id).split('.')[0];

/** A quest ship we just created: hand it to the host so every captain sees it. */
export function share(e) {
  if (!isClient()) return;
  e.tmpId = newId(); pendingShare.set(e.tmpId, e);
  session.send({ type: MSG.SPAWN, tmp: e.tmpId, kind: e.kind, x: e.x, z: e.z, h: e.h, speed: e.speed, quest: !!e.quest });
}

function applyWeather([phase, t]) {
  const G = api.G, live = G.running && !G.over;
  if (phase !== G.wx.phase) {
    if (phase === 'brewing' && live) api.toast('The glass is falling. A storm is coming: shorten sail or risk the rigging.', 4);
    if (phase === 'clearing' && live) api.toast('The storm is blowing itself out.', 2.6);
    G.wx.phase = phase;
  }
  if (typeof t === 'number') G.wx.t = t;
}

/** Remote captains near a point (for kegs). */
export function captainNear(x, z, r) {
  for (const c of remotes.values()) if (c.ship && !c.ship.sinking && Math.hypot(c.ship.x - x, c.ship.z - z) < r) return true;
  return false;
}
/** Does a ball at x,y,z touch another captain's ship? (cosmetic on the shooter's screen) */
export function captainHit(x, y, z, hitTest) {
  for (const c of remotes.values()) if (c.ship && hitTest(c.ship, x, y, z)) return c.ship;
  return null;
}
/** Another captain just hurt us. */
export function hitBy(cap) { if (cap != null) lastHit = { by: cap, t: performance.now() }; }
/** We went down. If another captain did it in the last 20 s, they get credit and half our purse. */
export function captainSunk() {
  if (!lastHit || performance.now() - lastHit.t > 20000 || !pvp()) return;
  const m = { type: MSG.CAPSUNK, by: lastHit.by, v: myId(), prize: Math.round(api.G.gold * 0.5) };
  lastHit = null;
  sendShared(m);
  if (isHost()) onShared({ ...m, from: 0 }); // the host's own news reaches no one else through relay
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
