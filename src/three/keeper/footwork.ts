import * as THREE from 'three';
import type { KeeperFrame } from '../types';
import { KEEPER_HOME } from '../constants';
import { CH } from './poses';
import { D } from './skeleton';
import { clamp, lerp, smooth, smoother } from './math';
import { FX } from './fx';
import type { KeeperBrain } from './brain';

export interface Foot { x: number; z: number; yaw: number; swing: number; fx: number; fz: number; tx: number; tz: number; lift: number; pitch: number; dur: number; hold: number; load: number }
export const newFoot = (i: number): Foot => ({ x: (i ? 1 : -1) * 0.26, z: KEEPER_HOME.z + 0.05, yaw: 0, swing: -1, fx: 0, fz: 0, tx: 0, tz: 0, lift: 0, pitch: 0, dur: 0.13, hold: 0, load: 0 });

const _a = new THREE.Vector3(), _m = new THREE.Matrix4();

/** Lateral shuffle: wander while idle, track the aim while the player drags, sometimes feint. */
export function lateral(b: KeeperBrain, dt: number, f: KeeperFrame, vmax: number) {
  const lvl = f.level;
  if (f.aim) {
    // the better she reads the shooter, the further she steps into the line of the shot
    b.tx = clamp(f.aim.x * (0.1 + 0.7 * b.read), -1.0, 1.0);
    if (lvl === 'svar' && b.t > b.feintUntil + 0.8 && b.rng() < dt * 0.5) { b.feintUntil = b.t + 0.55; b.feintDir = b.rng() < 0.5 ? -1 : 1; b.tx += b.feintDir * 0.3; }
  } else if (b.phase === 'ready' && b.t > b.nextWander) {
    const fwd = b.rng() < 0.3 ? 0.2 + 0.4 * b.rng() : 0;
    if (!b.armed) b.tz = KEEPER_HOME.z + fwd;
    b.tx = clamp((b.rng() - 0.5) * 0.9, -0.45, 0.45); b.nextWander = b.t + 1.3 + b.rng() * 1.6;
  }
  const want = clamp((b.tx - b.x) * 5, -vmax * (f.aim ? 0.8 : 0.45), vmax * (f.aim ? 0.8 : 0.45));
  const dv = clamp(want - b.vx, -9 * dt, 9 * dt);
  b.vx += dv;
  if (Math.abs(b.tx - b.x) < 0.015 && Math.abs(b.vx) < 0.05) b.vx = 0;
  // forwards and back; she holds her ground once the ball is in the air
  const wz = b.phase === 'react' ? 0 : clamp((b.tz - b.z) * 4, -0.8, b.armed ? 1.3 : 0.6);
  b.vz += clamp(wz - b.vz, -6 * dt, 6 * dt);
  if (Math.abs(b.tz - b.z) < 0.015 && Math.abs(b.vz) < 0.05) b.vz = 0;
}

/** Feet get re-planted where they currently are (no pop). */
export function plantFeet(b: KeeperBrain) {
  for (let i = 0; i < 2; i++) {
    const ft = b.feet[i];
    ft.x = b.footW[i].x; ft.z = b.footW[i].z; ft.swing = -1;
    ft.hold = ft.load = ft.lift = ft.pitch = 0;
    ft.yaw = b.rootYaw() + (i ? 0.14 : -0.14);
  }
}
/** Initialise the free-foot springs at the actual current pelvis-frame positions. */
export function freeFeetFromWorld(b: KeeperBrain) {
  b.sk.pelvis.updateMatrixWorld(true); _m.copy(b.sk.pelvis.matrixWorld).invert();
  for (let i = 0; i < 2; i++) { _a.copy(b.footW[i]); _a.y = Math.max(_a.y, D.ankle); _a.applyMatrix4(_m); const o = i ? CH.fp1 : CH.fp0; b.pos[o] = _a.x; b.pos[o + 1] = _a.y; b.pos[o + 2] = _a.z; b.vel[o] = b.vel[o + 1] = b.vel[o + 2] = 0; }
}

/** Foot stepping: planted feet stay put; the body's shuffle triggers real alternating steps (weight moves over the other foot, then lift, heel-toe roll, place). */
export function stepFeet(b: KeeperBrain, dt: number, active: boolean) {
  const yaw = b.rootYaw(), rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = Math.sin(yaw), fz = Math.cos(yaw);
  const W = b.stanceW.x, nice = FX.feet;
  const anySwing = b.feet.some((ft) => ft.swing >= 0 || ft.hold > 0);
  let worst = -1, we = 0.075;
  b.feet.forEach((ft, i) => {
    const sgn = i ? 1 : -1;
    const dx = b.x + rx * sgn * W + fx * 0.05 + b.vx * 0.09, dz = b.z + rz * sgn * W + fz * 0.05 + b.vz * 0.09;
    ft.tx = dx; ft.tz = dz;
    if (ft.hold > 0) { ft.hold -= dt; ft.load = smooth(1 - ft.hold / 0.06); if (ft.hold <= 0) { ft.hold = 0; ft.swing = 0; ft.fx = ft.x; ft.fz = ft.z; ft.dur = clamp(0.12 + 0.5 * Math.max(0, Math.hypot(ft.x - dx, ft.z - dz) - 0.075), 0.13, 0.22); } }
    else if (ft.swing >= 0) {
      ft.swing += dt / (nice ? ft.dur : 0.13);
      const u = Math.min(1, ft.swing), e = smoother(u);
      ft.lift = Math.sin(Math.PI * u) * 0.075;
      if (nice) { // heel-toe: toe-off early, heel strike late
        ft.pitch = 0.55 * (u < 0.4 ? Math.sin(Math.PI * u / 0.4) : 0) - 0.35 * (u > 0.7 ? Math.sin(Math.PI * (u - 0.7) / 0.3) : 0);
        ft.lift += 0.14 * Math.max(0, Math.sin(ft.pitch));
      }
      const tgx = dx + b.vx * 0.05, tgz = dz + b.vz * 0.05;
      ft.x = lerp(ft.fx, tgx, e); ft.z = lerp(ft.fz, tgz, e);
      if (u >= 1) { ft.swing = -1; ft.lift = 0; ft.pitch = 0; ft.load = 0; }
    } else {
      ft.lift = 0; ft.pitch = 0; ft.load = 0;
      const e = Math.hypot(ft.x - dx, ft.z - dz); if (e > we) { we = e; worst = i; }
    }
    ft.yaw = lerp(ft.yaw, yaw + sgn * 0.14, 1 - Math.exp(-dt * 12));
  });
  if (active && worst >= 0 && !anySwing) { const ft = b.feet[worst]; if (nice) ft.hold = 0.06; else { ft.swing = 0; ft.fx = ft.x; ft.fz = ft.z; } }
}
