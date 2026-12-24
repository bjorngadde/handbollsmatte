import { CH, N_CH } from './poses';
import { clamp } from './math';
import { FX } from './fx';
import type { KeeperBrain } from './brain';

/** A spring that chases a moving target `f` (so it lags and overshoots when `f` changes quickly). */
interface Lag { x: number; v: number }
const lag = (): Lag => ({ x: 0, v: 0 });
const chase = (s: Lag, f: number, w: number, z: number, dt: number, lim: number) => {
  const n = Math.max(1, Math.ceil(dt * w / 0.3)), h = dt / n;
  for (let i = 0; i < n; i++) { s.v += (w * w * (f - s.x) - 2 * z * w * s.v) * h; s.x += s.v * h; s.x = clamp(s.x, -lim, lim); }
};
const lags = (n: number) => Array.from({ length: n }, lag);

/**
 * Follow-through. The spine, neck/head and both hands hang off the body on under-damped springs whose targets come from the
 * body's accelerations (shuffle / dive, vertical bounce) and the torso's turning, so every direction change drags and overshoots:
 * the hips lead, the spine follows, the head follows the spine (further out = later), the arms overlap.
 */
export class Secondary {
  private spine = lags(3); private head = lags(3); private hand = [lags(3), lags(3)];
  private pvx = 0; private pvy = 0; private pw = [0, 0, 0, 0, 0, 0]; private ready = false;
  ax = 0; ay = 0;

  update(b: KeeperBrain, dt: number) {
    const vy = b.vy + b.vel[CH.pel + 1], vx = b.vx;
    const w = [b.vel[CH.tor], b.vel[CH.tor + 1], b.vel[CH.tor + 2], b.vel[CH.pelR], b.vel[CH.pelR + 1], b.vel[CH.pelR + 2]];
    if (!this.ready) { this.pvx = vx; this.pvy = vy; this.ready = true; }
    this.ax += (clamp((vx - this.pvx) / dt, -30, 30) - this.ax) * Math.min(1, dt * 25);
    this.ay += (clamp((vy - this.pvy) / dt, -30, 30) - this.ay) * Math.min(1, dt * 25);
    this.pvx = vx; this.pvy = vy;
    const a = this.ax, up = this.ay, [wt0, wt1, wt2, wp0, wp1, wp2] = w;
    // spine: leans against the acceleration, hangs back from the hips' turning (hips lead, shoulders follow)
    chase(this.spine[2], 0.007 * a - 0.035 * wp2, 13, 0.42, dt, 0.25);
    chase(this.spine[0], 0.004 * up - 0.03 * wp0, 12, 0.45, dt, 0.22);
    chase(this.spine[1], -0.04 * wp1, 12, 0.5, dt, 0.3);
    // head: a softer second link on the spine, nods with the bounce and trails the torso's turning
    chase(this.head[2], 0.009 * a - 0.04 * wt2, 9.5, 0.4, dt, 0.3);
    chase(this.head[0], 0.009 * up - 0.04 * wt0, 9, 0.4, dt, 0.28);
    chase(this.head[1], -0.05 * wt1, 9, 0.5, dt, 0.35);
    // hands float behind the motion (pelvis frame, metres)
    for (let i = 0; i < 2; i++) {
      const h = this.hand[i];
      chase(h[0], -0.004 * a, 11 + i * 0.7, 0.35, dt, 0.12); chase(h[1], -0.0035 * up, 12 - i * 0.6, 0.3, dt, 0.12); chase(h[2], -0.012 * wt0, 10, 0.4, dt, 0.1);
    }
  }
  /** add the lags onto the pose channels (k = overall strength) */
  apply(o: number[], k: number) {
    if (!FX.sec || k <= 0) return;
    o[CH.tor] += k * this.spine[0].x; o[CH.tor + 1] += k * this.spine[1].x; o[CH.tor + 2] += k * this.spine[2].x;
    o[CH.head] += k * this.head[0].x; o[CH.head + 1] += k * this.head[1].x; o[CH.head + 2] += k * this.head[2].x;
    for (let i = 0; i < 2; i++) { const p = i ? CH.hp1 : CH.hp0, h = this.hand[i]; o[p] += k * h[0].x; o[p + 1] += k * h[1].x; o[p + 2] += k * h[2].x; }
  }
}

/** Goal easing time constants (s) per channel: a goal that jumps (a new pose) reaches the springs as a short ramp, so the onset is smooth (no infinite jerk). */
export const EASE: number[] = (() => {
  const t = new Array(N_CH).fill(0);
  for (let i = 0; i < CH.face; i++) t[i] = 0.03;
  for (const o of [CH.hp0, CH.hp1, CH.hq0, CH.hq1, CH.hl0, CH.hl1]) for (let i = 0; i < 3; i++) t[o + i] = 0.05;
  return t;
})();
