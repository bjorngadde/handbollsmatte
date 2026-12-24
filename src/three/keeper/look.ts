import * as THREE from 'three';
import type { KeeperFrame } from '../types';
import { CAM_HOME } from '../constants';
import { CH } from './poses';
import { clamp } from './math';
import { FX } from './fx';
import type { KeeperBrain } from './brain';

const CAMERA = CAM_HOME.pos, NET = new THREE.Vector3(0, 1.0, -1);

/** The world point the keeper looks at (ball in a save, otherwise whatever the current mood / aim asks for). */
export function lookTarget(b: KeeperBrain, f: KeeperFrame | undefined, out: THREE.Vector3) {
  if (b.lookFixed) return out.copy(b.lookFixed);
  const l = b.ex.look, ball = f?.ball;
  if (b.phase !== 'ready' && b.phase !== 'recover' && ball) return out.copy(ball.pos);
  if (l === 'camera') return out.copy(CAMERA);
  if (l === 'net') return out.copy(NET);
  if (l === 'down') return out.set(b.x, 0.1, b.z + 1.2);
  if (b.plan && b.phase !== 'ready') return out.copy(b.plan.P);
  // The reticle is behind the keeper. Track the throwing hand while lining up.
  if (ball && ball.phase !== 'hidden') return out.copy(ball.pos);
  if (f?.aim) return out.copy(f.aim);
  return out.copy(CAMERA);
}

const _t = new THREE.Vector3(), _n = new THREE.Vector3();
const sm = (s: { x: number; v: number }, goal: number, w: number, z: number, dt: number) => {
  const n = Math.max(1, Math.ceil(dt * w / 0.3)), h = dt / n;
  for (let i = 0; i < n; i++) { s.v += (w * w * (goal - s.x) - 2 * z * w * s.v) * h; s.x += s.v * h; }
};

/**
 * Gaze: the head stays on the target while the body moves (the direction is re-measured in the chest frame every frame),
 * a little behind the eyes (reaction delay + soft spring); the eyes jump first and make small saccades; big gaze shifts trigger a blink.
 */
export class Look {
  private w = 0; private fy = 0; private fp = 0; private hy = { x: 0, v: 0 }; private hp = { x: 0, v: 0 };
  private sacY = 0; private sacP = 0; private sacAt = 1; private ey = 0; private ep = 0;

  /** extra head yaw / pitch (added to the pose channels) */
  headOffsets(b: KeeperBrain, dt: number, f: KeeperFrame | undefined, out: { y: number; p: number }) {
    const sk = b.sk, o = b.out;
    const on = b.moodCur !== 'tease' && dt > 0;
    const wGoal = !on ? 0 : b.phase === 'ready' || b.phase === 'react' || b.phase === 'recover' ? 1 : b.phase === 'crouch' || b.phase === 'block' ? 0.9 : b.phase === 'air' ? 0.55 : 0.2;
    this.w += (wGoal - this.w) * (dt > 0 ? 1 - Math.exp(-dt * 9) : 1);
    // direction to the target in the chest frame, measured from the neck (independent of the head's own pose)
    sk.neck.getWorldPosition(_n); _t.copy(b.lookT); sk.chest.worldToLocal(_t); _n.copy(sk.chest.worldToLocal(_n)); _t.sub(_n);
    const yaw = Math.atan2(_t.x, _t.z), pitch = Math.atan2(_t.y - 0.15, Math.hypot(_t.x, _t.z));
    const cy = clamp(yaw, -1.1, 1.1) - o[CH.head + 1], cp = -clamp(pitch, -0.7, 0.7) - o[CH.head];
    if (dt <= 0) { this.fy = cy; this.fp = cp; this.hy.x = cy * 0.55 * b.lookGain * this.w; this.hp.x = cp * 0.5 * b.lookGain * this.w; this.hy.v = this.hp.v = 0; }
    else { const k = 1 - Math.exp(-dt / 0.07); this.fy += (cy - this.fy) * k; this.fp += (cp - this.fp) * k; sm(this.hy, this.fy * 0.55 * b.lookGain, 10, 0.8, dt); sm(this.hp, this.fp * 0.5 * b.lookGain, 10, 0.8, dt); }
    out.y = this.hy.x * this.w; out.p = this.hp.x * this.w;
  }

  /** eye yaw/pitch (aligned head frame) towards the target, from the head's actual pose; returns via b.eyeYaw / b.eyePitch */
  eyes(b: KeeperBrain, dt: number) {
    const sk = b.sk;
    _t.copy(b.lookT); sk.head.worldToLocal(_t); _t.set(_t.x, _t.y - 0.15, _t.z - 0.1);
    let ey = clamp(Math.atan2(_t.x, _t.z), -0.5, 0.5), ep = clamp(Math.atan2(_t.y, Math.hypot(_t.x, _t.z)), -0.4, 0.4);
    if (!FX.life || dt <= 0) { const k = dt > 0 ? 1 - Math.exp(-dt * 30) : 1; b.eyeYaw += (ey - b.eyeYaw) * k; b.eyePitch += (ep - b.eyePitch) * k; return; }
    // saccades: small quick jumps of the gaze every so often (more when idle)
    if (b.t > this.sacAt) { this.sacY = (b.rng2() - 0.5) * 0.09; this.sacP = (b.rng2() - 0.5) * 0.05; this.sacAt = b.t + 0.5 + b.rng2() * 1.8; }
    ey = clamp(ey + this.sacY, -0.5, 0.5); ep = clamp(ep + this.sacP, -0.4, 0.4);
    // a big gaze shift: blink with it
    if (Math.abs(ey - this.ey) > 0.3 && b.blinkT < 0 && b.t > b.blinkAt - 1.6) b.blinkAt = b.t;
    this.ey = ey; this.ep = ep;
    const k = 1 - Math.exp(-dt * 55);
    b.eyeYaw += (ey - b.eyeYaw) * k; b.eyePitch += (ep - b.eyePitch) * k;
  }
}
