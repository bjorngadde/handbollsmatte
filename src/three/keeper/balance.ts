import { CH } from './poses';
import { clamp, smooth } from './math';
import { FX } from './fx';
import type { Plan } from './plan';
import type { KeeperBrain } from './brain';

const sp = (s: { x: number; v: number }, goal: number, w: number, z: number, dt: number) => {
  const n = Math.max(1, Math.ceil(dt * w / 0.3)), h = dt / n;
  for (let i = 0; i < n; i++) { s.v += (w * w * (goal - s.x) - 2 * z * w * s.v) * h; s.x += s.v * h; }
};

/**
 * Weight and balance (standing): the pelvis tracks over the support feet (the centre of mass moves over the planted foot before
 * the other lifts), the hips tilt and the shoulders counter-rotate to stay level, plus slow idle weight shifts.
 */
export class Balance {
  private cx = { x: 0, v: 0 }; private cz = { x: 0, v: 0 }; private ws = { x: 0, v: 0 }; private wsGoal = 0; private wsNext = 1.5;
  /** pelvis offset (root frame, m) the support asks for; read by tests */
  off = 0;

  update(b: KeeperBrain, dt: number, moodOn: boolean) {
    const o = b.out, yaw = b.rootYaw(), rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = Math.sin(yaw), fz = Math.cos(yaw);
    // support centre in the root frame; a swinging foot carries no weight
    let sw = 0, sxs = 0, szs = 0;
    b.feet.forEach((ft) => {
      const w = ft.swing >= 0 ? 1 - Math.sin(Math.PI * Math.min(1, ft.swing)) : 1 - 0.7 * ft.load;
      const dx = ft.x - b.x, dz = ft.z - b.z; sw += w; sxs += w * (dx * rx + dz * rz); szs += w * (dx * fx + dz * fz);
    });
    const sx = sw > 0.05 ? sxs / sw : 0, szc = sw > 0.05 ? szs / sw : 0;
    const on = b.plantW.x * (b.phase === 'ready' || b.phase === 'react' ? 1 : 0);
    sp(this.cx, 0.42 * sx * on, 14, 0.85, dt); sp(this.cz, 0.35 * (szc - 0.05) * on, 14, 0.85, dt);
    // idle weight shifts: now and then she settles her weight on the other leg
    const calm = b.phase === 'ready' && !moodOn && !b.ex.hop ? 1 : 0;
    if (b.t > this.wsNext) { this.wsGoal = (b.rng2() < 0.5 ? -1 : 1) * (0.4 + 0.6 * b.rng2()); this.wsNext = b.t + 2.2 + b.rng2() * 3.5; }
    sp(this.ws, this.wsGoal * calm, 5, 0.9, dt);
    const px = this.cx.x + 0.03 * this.ws.x; this.off = px;
    const roll = -0.5 * this.cx.x - 0.05 * this.ws.x;
    o[CH.pel] += px; o[CH.pel + 2] += this.cz.x;
    o[CH.pelR + 2] += roll; o[CH.tor + 2] -= 0.7 * roll; // hips tilt, shoulders stay level
    o[CH.pel + 1] -= 0.012 * Math.abs(this.ws.x);
    // hips turn into the travel direction a touch; the shoulders counter-rotate
    const hy = clamp(0.03 * b.vx, -0.08, 0.08) * on; o[CH.pelR + 1] += hy; o[CH.tor + 1] -= 0.8 * hy;
  }
}

/** Before a jump she sinks and loads: lower, torso forward, arms swing back, then the launch. s = seconds since release. */
export function anticipate(b: KeeperBrain, pl: Plan, s: number) {
  if (!FX.anticip) return;
  const u = smooth(1 - (pl.tPush - s) / 0.15), g = b.goal;
  g[CH.pel + 1] -= 0.07 * u; g[CH.tor] += 0.12 * u; g[CH.head] -= 0.1 * u;
  for (const h of [CH.hp0, CH.hp1]) { g[h + 1] -= 0.22 * u; g[h + 2] -= 0.14 * u; }
}
