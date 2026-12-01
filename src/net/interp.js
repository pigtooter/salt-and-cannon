// Snapshot interpolation for remote ships: render each one slightly in the past,
// blending between the two snapshots that bracket the render time.

const wrapAngle = a => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };

export class InterpBuffer {
  constructor(max = 32) { this.max = max; this.frames = []; }

  push(t, state) {
    const f = this.frames;
    if (f.length && t <= f[f.length - 1].t) return; // out of order or duplicate
    f.push({ t, state });
    if (f.length > this.max) f.shift();
  }

  // Returns the interpolated state at time t, or null if nothing buffered yet.
  sample(t) {
    const f = this.frames;
    if (!f.length) return null;
    if (t <= f[0].t) return f[0].state;
    for (let i = f.length - 1; i > 0; i--) {
      const a = f[i - 1], b = f[i];
      if (t >= a.t && t <= b.t) {
        const k = (t - a.t) / (b.t - a.t || 1);
        return lerpShip(a.state, b.state, k);
      }
    }
    // Past the newest frame: extrapolate briefly along heading, then hold.
    const last = f[f.length - 1].state;
    const dt = Math.min(0.25, (t - f[f.length - 1].t) / 1000);
    return { ...last, x: last.x + Math.sin(last.h) * last.speed * dt, z: last.z + Math.cos(last.h) * last.speed * dt };
  }
}

export function lerpShip(a, b, k) {
  return {
    ...b,
    x: a.x + (b.x - a.x) * k,
    z: a.z + (b.z - a.z) * k,
    h: a.h + wrapAngle(b.h - a.h) * k,
    speed: a.speed + (b.speed - a.speed) * k,
    sailFrac: a.sailFrac + (b.sailFrac - a.sailFrac) * k,
  };
}
