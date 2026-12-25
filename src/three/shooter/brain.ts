import * as THREE from 'three';
import type { ShooterFrame, ShotResult } from '../types';
import { SHOOTER_SPOT } from '../constants';
import type { Skeleton } from '../keeper/skeleton';
import { KeeperBrain } from '../keeper/brain';
import { CH, N_CH, READY } from '../keeper/poses';
import { smooth, smoother, clamp, lerp } from '../keeper/math';
import { updateFace } from '../keeper/facectl';
import { freeFeetFromWorld, plantFeet } from '../keeper/footwork';
import { springStep } from '../keeper/math';
import { FX } from '../keeper/fx';
import { idle, react, receive, stance, waiting } from './poses';
import { BLEND, RELEASE, throwPose } from './throw';

export type Mode = 'hidden' | 'catch' | 'ready' | 'drag' | 'throw' | 'after' | 'react';
/** foot targets in the stance frame: x = her left, z = towards the goal (the frame never turns, so aiming does not drag the feet) */
interface Spot { x: number; z: number; yaw: number }
const STANCE: Record<string, Spot[]> = {
  neutral: [{ x: -0.2, z: -0.04, yaw: -0.1 }, { x: 0.2, z: 0.04, yaw: 0.1 }],
  ready: [{ x: -0.24, z: -0.2, yaw: -0.75 }, { x: 0.2, z: 0.3, yaw: 0.1 }],
  thrown: [{ x: -0.1, z: 0.1, yaw: -0.2 }, { x: 0.2, z: 0.3, yaw: 0.1 }],
};
interface Step { cur: Spot; from: Spot; to: Spot; t0: number; dur: number; on: boolean }
const CAMP = new THREE.Vector3(0.75, 2.0, 10.3), GOALP = new THREE.Vector3(0, 1, 0), KEEPP = new THREE.Vector3(0, 1.55, 0.6);
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3(), _m = new THREE.Vector3(), _h = new THREE.Vector3();

/** The shooter: a KeeperBrain-driven body (same springs, IK, follow-through, look-at) with her own state machine and poses. */
export class ShooterBrain extends KeeperBrain {
  mode: Mode = 'hidden'; mt = 0; pullS = 0; bias = 0; result: ShotResult | null = null; queued: ShotResult | null = null; reactT = 0;
  toe = 0; prevPhase = 'hidden'; hop = 0; hopOn = false;
  private steps: Step[] = [0, 1].map(() => ({ cur: { x: 0, z: 0, yaw: 0 }, from: { x: 0, z: 0, yaw: 0 }, to: { x: 0, z: 0, yaw: 0 }, t0: 0, dur: 0.2, on: false }));
  private stanceName = 'neutral'; private gaze = 0; private gazeAt = 1;
  /** throwing hand's palm normal during the throw, goal-aligned (+z = goal) */
  readonly palm = new THREE.Vector3();
  private gone = true; private off = new Array<number>(N_CH).fill(0); private prev = new Array<number>(N_CH).fill(0);
  readonly ball = new THREE.Vector3(); private incoming = new THREE.Vector3();

  constructor(sk: Skeleton, seed = 11) {
    super(sk, seed, 'anna');
    this.x = SHOOTER_SPOT.x; this.z = SHOOTER_SPOT.z; this.lookGain = 1.7; this.nextWander = 1e9;
    for (const a of [this.pos, this.goal, this.goalS, this.out]) a[CH.yaw] = Math.PI;
    this.steps.forEach((s, i) => { Object.assign(s.cur, STANCE.neutral[i]); Object.assign(s.to, STANCE.neutral[i]); });
    this.placeFeet(0);
  }

  // ---- gameplay hooks
  /** s from release() until the ball leaves the hand */
  get releaseAt() { return RELEASE; }
  release(shot: { aim: THREE.Vector3; speed: number }) {
    this.mode = 'throw'; this.mt = 0; this.gone = false; this.queued = null;
    this.lookFixed ??= new THREE.Vector3(); this.lookFixed.copy(shot.aim); this.bias = this.aimBias(shot.aim, 1);
    // what the throw starts from: the difference to its first pose fades out over BLEND
    for (let i = 0; i < N_CH; i++) this.goal[i] = READY[i];
    throwPose(this.goal, 0, this.palm); this.goal[CH.yaw] = Math.PI + this.bias;
    for (let i = 0; i < N_CH; i++) this.off[i] = this.out[i] - this.goal[i];
    // plant the front foot before the hips turn; the back foot comes through after the release
    this.stanceName = 'thrown';
    this.stepFoot(1, { x: 0.22, z: 0.52, yaw: 0 }, this.t, 0.1);
    this.stepFoot(0, { x: -0.15, z: 0.36, yaw: -0.15 }, this.t + RELEASE + 0.07, 0.3);
  }
  result_(r: ShotResult) { if (this.mode === 'throw' && this.mt < 0.5) this.queued = r; else this.startReact(r); }
  private startReact(r: ShotResult) { this.result = r; this.mode = 'react'; this.mt = 0; this.easeK = 1.8; this.setStance('thrown', 0.3); }
  private aimBias(aim: THREE.Vector3, k: number) { return clamp(Math.atan2(this.x - aim.x, this.z - aim.z), -0.5, 0.5) * k; }

  // ---- feet: world positions from the fixed stance frame (facing the goal), stepped with lift and heel-toe
  private world(s: Spot, out: { x: number; z: number }) { out.x = this.x - s.x; out.z = this.z - s.z; }
  setStance(name: string, delay = 0) {
    if (this.stanceName === name) return; this.stanceName = name;
    STANCE[name].forEach((to, i) => { const st = this.steps[i]; Object.assign(st.from, st.cur); Object.assign(st.to, to); st.t0 = this.t + delay + i * 0.12; st.dur = 0.22; st.on = true; });
  }
  stepFoot(i: number, to: Spot, t0: number, dur: number) { const st = this.steps[i]; Object.assign(st.from, st.cur); Object.assign(st.to, to); st.t0 = t0; st.dur = dur; st.on = true; }
  private placeFeet(dt: number) {
    const p = { x: 0, z: 0 };
    this.steps.forEach((st, i) => {
      const ft = this.feet[i]; let lift = 0, pitch = 0;
      if (st.on) {
        const u = (this.t - st.t0) / st.dur;
        if (u >= 1) { Object.assign(st.cur, st.to); st.on = false; }
        else if (u > 0) { const e = smoother(u); st.cur.x = lerp(st.from.x, st.to.x, e); st.cur.z = lerp(st.from.z, st.to.z, e); st.cur.yaw = lerp(st.from.yaw, st.to.yaw, e); lift = Math.sin(Math.PI * u) * 0.08; pitch = 0.55 * (u < 0.4 ? Math.sin(Math.PI * u / 0.4) : 0) - 0.35 * (u > 0.7 ? Math.sin(Math.PI * (u - 0.7) / 0.3) : 0); lift += 0.14 * Math.max(0, Math.sin(pitch)); }
      }
      if (this.toe && !st.on) { pitch = 0.32 * this.toe; lift = 0.14 * Math.sin(pitch); }
      if (i === 0 && this.mode === 'throw') { // the back heel comes up as the hips drive through
        const heel = 0.6 * smooth((this.mt - 0.08) / 0.17) * (1 - smooth((this.mt - 0.36) / 0.16));
        pitch = Math.max(pitch, heel); lift = Math.max(lift, 0.14 * Math.sin(heel));
      }
      this.world(st.cur, p); ft.x = p.x; ft.z = p.z; ft.yaw = Math.PI + st.cur.yaw; ft.lift = lift; ft.pitch = pitch; ft.swing = -1;
    });
    void dt;
  }
  private anyStep() { return this.steps.some((s) => s.on && this.t >= s.t0); }

  // ---- per-frame
  tick(dt: number, f: ShooterFrame) {
    dt = clamp(dt, 1e-4, 1 / 20); this.bindDims(); this.t += dt; this.mt += dt;
    // the frame that reaches the release shows exactly the release pose, so the ball leaves the same hand at every frame rate
    if (this.mode === 'throw' && !this.gone && this.mt >= RELEASE - 1e-6) { this.mt = RELEASE; this.gone = true; }
    // phase -> mode
    const ph = f.phase;
    if (ph !== this.prevPhase) {
      if (ph === 'hidden') { this.mode = 'hidden'; this.mt = 0; this.setStance('neutral', 0.1); this.easeK = 1; }
      else if ((ph === 'ready') && (this.mode === 'hidden' || this.mode === 'react' || this.mode === 'after' || this.mode === 'throw')) { this.mode = 'catch'; this.mt = 0; this.easeK = 1; this.incoming.copy(this.sk.chest.getWorldPosition(_v)).add(_w.set(0, 0.25, -0.9)); }
      else if (ph === 'drag' && this.mode !== 'throw') { this.mode = 'drag'; this.mt = 0; }
      else if (ph === 'ready' && this.mode === 'drag') { this.mode = 'ready'; this.mt = 0; }
      this.prevPhase = ph;
    }
    if (this.mode === 'catch' && this.mt > 0.34) this.setStance('ready', 0);
    if (this.mode === 'catch' && this.mt > 0.85) { this.mode = 'ready'; this.mt = 0; }
    if (this.mode === 'throw' && this.mt > 0.95) { this.mode = 'after'; this.mt = 0; this.easeK = 1; if (this.queued) { const q = this.queued; this.startReact(q); } }
    if (this.mode === 'throw' && this.queued && this.mt > 0.5) this.startReact(this.queued);
    if (this.mode === 'react') this.reactT += 0; // (kept for the lab)
    this.pullS += ((f.drag?.pull ?? 0) - this.pullS) * (1 - Math.exp(-dt * 14));

    // goals
    for (let i = 0; i < N_CH; i++) this.goal[i] = READY[i]; this.add.fill(0); this.toe = 0;
    this.goal[CH.yaw] = Math.PI;
    const fd = this.fid;
    if (this.mode === 'hidden') {
      if (fd.k < 0 && this.t > fd.next) { fd.k = 0; fd.t0 = this.t; fd.dur = 1.5; }
      if (fd.k >= 0 && this.t > fd.t0 + fd.dur) { fd.k = -1; fd.next = this.t + 3 + this.rng2() * 5; }
    } else fd.k = -1;
    let hop = 0;
    switch (this.mode) {
      case 'hidden': idle(this); break;
      case 'catch': receive(this, this.mt); break;
      case 'ready': case 'drag': { if (f.drag?.aim) this.bias += (this.aimBias(f.drag.aim, 0.6) - this.bias) * Math.min(1, dt * 6); else this.bias *= Math.exp(-dt * 3); stance(this, this.mode === 'drag' ? this.pullS : 0, Math.sin(this.t * 1.1)); break; }
      case 'throw': throwPose(this.goal, this.mt, this.palm); break;
      case 'after': waiting(this); break;
      case 'react': hop = react(this, this.result!, this.mt); break;
    }
    this.goal[CH.yaw] = Math.PI + this.bias;
    if (this.mode !== 'throw' && this.mode !== 'ready' && this.mode !== 'drag') this.bias *= Math.exp(-dt * 2);
    this.hop = hop;

    // gaze
    this.lookFixed ??= new THREE.Vector3();
    if (this.mode === 'hidden') { if (this.t > this.gazeAt) { this.gaze = this.rng2() < 0.5 ? 0 : 1; this.gazeAt = this.t + 1.5 + this.rng2() * 2.5; } this.lookFixed.copy(this.gaze ? KEEPP : GOALP); }
    else if (this.mode === 'catch') this.lookFixed.copy(this.ball);
    else if (this.mode === 'ready' || this.mode === 'drag') this.lookFixed.copy(f.drag?.aim ?? (this.rng2() < 0 ? GOALP : KEEPP));
    else if (this.mode === 'throw' || this.mode === 'after') { if (f.phase === 'flying' || f.phase === 'done') this.lookFixed.copy(f.ball); }
    else if (this.mode === 'react') this.lookFixed.copy(this.result === 'goal' || this.result === 'corner' ? CAMP : GOALP);

    // hop / plant, springs, feet
    const want = hop > 0.002 ? 0 : 1;
    if (want !== this.plantGoal) { if (want === 0) freeFeetFromWorld(this); else { plantFeet(this); this.steps.forEach((st, i) => { st.cur.x = this.x - this.feet[i].x; st.cur.z = this.z - this.feet[i].z; st.cur.yaw = this.feet[i].yaw - Math.PI; st.from = { ...st.cur }; }); this.stanceName = ''; this.setStance(this.mode === 'react' ? 'thrown' : 'ready'); } this.plantGoal = want; }
    this.y = hop;
    springStep(this.plantW, this.plantGoal, 28, 1, dt);
    const authored = this.mode === 'throw';
    if (authored) this.playThrow(dt); else this.stepSprings(dt, this.mode === 'react' ? 1.2 : 1);
    this.placeFeet(dt);
    for (let i = 0; i < N_CH; i++) this.out[i] = this.pos[i] + (authored ? 0 : this.add[i]);
    if (!authored) { this.sec.update(this, dt); this.sec.apply(this.out, 1); }
    updateFace(this, dt, false);
    this.applyRig(dt);
    void FX;
  }

  /** the throw bypasses the springs: the pose is the authored one (velocities are kept for what follows) */
  private playThrow(dt: number) {
    const k = 1 - smooth(this.mt / BLEND);
    for (let i = 0; i < N_CH; i++) {
      this.prev[i] = this.pos[i];
      this.pos[i] = this.goalS[i] = this.goal[i] + this.off[i] * k;
      this.vel[i] = (this.pos[i] - this.prev[i]) / dt;
    }
  }

  /** ball position in her throwing hand (after tick) */
  handPoint(out: THREE.Vector3) { return this.sk.wr[0].localToWorld(out.set(0, -0.07, 0.105)); }
  /** where the game should park the ball: in the catch it flies in to both hands, then travels to the throwing hand */
  ballPoint(out: THREE.Vector3) {
    this.handPoint(out);
    if (this.mode === 'catch') {
      const mid = _m.addVectors(this.sk.wr[0].localToWorld(_w.set(0, -0.09, 0.03)), this.sk.wr[1].localToWorld(_u.set(0, -0.09, 0.03))).multiplyScalar(0.5);
      const a = clamp(this.mt / 0.3, 0, 1), k = clamp((this.mt - 0.32) / 0.45, 0, 1);
      _h.copy(out); out.lerpVectors(this.incoming, mid, smoother(a)); if (k > 0) out.lerpVectors(mid, _h, smoother(k));
    }
    this.ball.copy(out); return out;
  }
}
