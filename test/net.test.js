import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packShip, unpackShip, makeRoomCode } from '../src/net/protocol.js';
import { InterpBuffer } from '../src/net/interp.js';

test('ship pack round-trips', () => {
  const s = { netId: 7, kind: 'navy', x: 12.345, z: -3.21, h: 3.1, speed: 9.87, sailFrac: 0.5, hull: 40, maxHull: 80, surrendered: true };
  const u = unpackShip(packShip(s));
  assert.equal(u.netId, 7); assert.equal(u.x, 12.3); assert.equal(u.hullFrac, 0.5);
  assert.equal(u.surrendered, true); assert.equal(u.sinking, false);
});

test('room codes are 5 unambiguous chars', () => {
  for (let i = 0; i < 200; i++) assert.match(makeRoomCode(), /^[A-HJKMNP-Z2-9]{5}$/);
});

test('interp blends and wraps heading across ±π', () => {
  const b = new InterpBuffer();
  b.push(0, { x: 0, z: 0, h: 3.1, speed: 0, sailFrac: 1 });
  b.push(100, { x: 10, z: 0, h: -3.1, speed: 0, sailFrac: 1 });
  const m = b.sample(50);
  assert.equal(m.x, 5);
  assert.ok(Math.abs(Math.abs(m.h) - Math.PI) < 0.01, `heading ${m.h} should pass through π, not 0`);
});
