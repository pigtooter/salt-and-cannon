// Wire protocol for Salt & Cannon multiplayer.
// Topology: one player hosts (peer-to-peer star). The host is authoritative for
// AI ships, cannonballs, damage, prizes and world events. Each client is
// authoritative for its own ship's movement (feels instant on a phone), and the
// host sanity-checks it.

export const PROTOCOL_VERSION = 1;
export const SNAPSHOT_HZ = 12;      // host -> clients world state
export const PLAYER_STATE_HZ = 15;  // client -> host own-ship state
export const INTERP_DELAY_MS = 150; // remote entities render this far in the past
export const MAX_CAPTAINS = 6;

export const MSG = {
  HELLO: 'hello',        // client -> host  {v, name, colors}
  WELCOME: 'welcome',    // host -> client  {v, id, hostTime, wind, wx, roster}
  REJECT: 'reject',      // host -> client  {reason}
  ROSTER: 'roster',      // host -> all     {captains:[{id,name,colors}]}
  STATE: 'state',        // client -> host  {seq, x, z, h, speed, sail, turn, aim, aimSide}
  FIRE: 'fire',          // client -> host  {kind:'port'|'stbd'|'bow'|'keg', aim, t}
  SNAPSHOT: 'snap',      // host -> all     {t, wind, ships:[...], balls:[...]}
  EVENT: 'evt',          // host -> all     {e:'sunk'|'struck', id, by, sur}
  HIT: 'hit',            // client -> host  {id, amt, sur, x, y, z}  a client's shot landed on a world ship
  PRIZE: 'prize',        // client -> host  {id, o:'burn'|'release'|'fireship'}  a client boarded a world ship
  SPAWN: 'spawn',        // client -> host  {tmp, kind, x, z, h, speed, quest}  hand a quest ship to the host
  SPAWNED: 'spawned',    // host -> client  {tmp, id}  ...which now has this world id
  CRATE: 'crate',        // any -> all      {cid, x, z, id, units, vx, vz}  cargo afloat
  TAKE: 'take',          // any -> all      {cid, units}  units left after someone picked some up
  KEG: 'keg',            // any -> all      {kid, x, z}  a powder keg dropped
  BOOM: 'boom',          // any -> all      {kid}  ...and its owner says it went off
  CAPSUNK: 'capsunk',    // any -> all      {by, v, prize}  a captain was sunk by another captain
  PING: 'ping',
  PONG: 'pong',
};

// Ships are packed as flat arrays to keep snapshots small on mobile data:
// [netId, kind, x, z, h, speed, sailFrac, hullFrac, flags, turn]
export const SHIP_FLAGS = { SINKING: 1, SURRENDERED: 2, DISGUISED: 4, FIRESHIP: 8, RELEASED: 16 };

const r1 = v => Math.round(v * 10) / 10;
const r3 = v => Math.round(v * 1000) / 1000;

export function packShip(s) {
  let f = 0;
  if (s.sinking) f |= SHIP_FLAGS.SINKING;
  if (s.surrendered || s.struck) f |= SHIP_FLAGS.SURRENDERED;
  if (s.released) f |= SHIP_FLAGS.RELEASED;
  if (s.disguised) f |= SHIP_FLAGS.DISGUISED;
  if (s.fireship) f |= SHIP_FLAGS.FIRESHIP;
  return [s.netId, s.kind, r1(s.x), r1(s.z), r3(s.h), r1(s.speed), r3(s.sailFrac ?? 1),
    r3(s.maxHull ? Math.max(0, s.hull) / s.maxHull : 1), f, r3(s.turn || 0)];
}

export function unpackShip(a) {
  const [netId, kind, x, z, h, speed, sailFrac, hullFrac, f, turn = 0] = a;
  return {
    netId, kind, x, z, h, speed, sailFrac, hullFrac, turn,
    released: !!(f & SHIP_FLAGS.RELEASED),
    sinking: !!(f & SHIP_FLAGS.SINKING),
    surrendered: !!(f & SHIP_FLAGS.SURRENDERED),
    disguised: !!(f & SHIP_FLAGS.DISGUISED),
    fireship: !!(f & SHIP_FLAGS.FIRESHIP),
  };
}

// Room codes avoid look-alike characters so they can be read aloud.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function makeRoomCode(n = 5) {
  let s = '';
  for (let i = 0; i < n; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}
export const peerIdForRoom = code => `salt-and-cannon-${code.toUpperCase()}`;

// Captain (player ship) state, sent client -> host and relayed in snapshots:
// [id, x, z, h, speed, sailFrac, turn, hullFrac, flags]
export const CAPTAIN_FLAGS = { SINKING: 1, DOCKED: 2, DISGUISED: 4 };

export function packCaptain(id, s, extra = {}) {
  let f = 0;
  if (s.sinking) f |= CAPTAIN_FLAGS.SINKING;
  if (extra.docked) f |= CAPTAIN_FLAGS.DOCKED;
  if (extra.disguised) f |= CAPTAIN_FLAGS.DISGUISED;
  return [id, r1(s.x), r1(s.z), r3(s.h), r1(s.speed), r3(s.sailFrac), r3(s.turn || 0),
    r3(s.maxHull ? s.hull / s.maxHull : 1), f];
}

export function unpackCaptain(a) {
  const [id, x, z, h, speed, sailFrac, turn, hullFrac, f] = a;
  return {
    id, x, z, h, speed, sailFrac, turn, hullFrac,
    sinking: !!(f & CAPTAIN_FLAGS.SINKING),
    docked: !!(f & CAPTAIN_FLAGS.DOCKED),
    disguised: !!(f & CAPTAIN_FLAGS.DISGUISED),
  };
}
