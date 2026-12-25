import * as THREE from 'three';
import type { Capsule, KeeperFrame, Mood, ShotPrediction } from '../types';
import { KEEPER_HOME } from '../constants';
import type { FaceParams } from '../character/face';
import { CH, N_CH, READY, SPRING, type Pose } from './poses';
import { D, D0, type Skeleton } from './skeleton';
import { LEVEL, planSave, readAfter, skillBoost, withRead, type Plan } from './plan';
import { F, buildSave, sample } from './save';
import { clamp, lerp, mulberry, smooth, springStep } from './math';
import { moodPose, newExtra, resetExtra } from './moods';
import { annaMood, VARIANTS } from './moodsAnna';
import { CAP_PARTS, CAP_RADII, updateColliders } from './colliders';
import { alertGoal, breathe, fidget, stanceGoal } from './idle';
import { freeFeetFromWorld, lateral, newFoot, plantFeet, stepFeet, type Foot } from './footwork';
import { updateFace } from './facectl';
import { applyRig } from './ik';
import { EASE, Secondary } from './secondary';
import { Balance } from './balance';
import { Look } from './look';
import { FX } from './fx';

export type Phase = 'ready' | 'react' | 'save';

const v = () => new THREE.Vector3();

/**
 * The keeper's "mind and body": a state machine (ready / save / mood) over critically-damped pose springs. The concerns live in
 * sibling modules (idle, footwork, saves, moods, facectl, ik, colliders), all operating on this one body state.
 * Works on a plain joint hierarchy (no rendering), so Node can run it headless.
 */
export class KeeperBrain {
  t = 0;
  x = 0; y = 0; z = KEEPER_HOME.z; vx = 0; vz = 0;
  tz = KEEPER_HOME.z;
  armed = false; private stepOut = 0; // the ball is in play: how far off her line she has chosen to stand
  phase: Phase = 'ready';
  plan: Plan | null = null;
  /** the save keyframe being acted out this frame (world space, see save.ts) */
  act: number[] | null = null; private readonly actBuf: number[] = new Array(F.N).fill(0);
  private fresh = false; private shots = 0;
  rng: () => number;
  /** separate stream for the cosmetic life layers (saccades, weight shifts), so they never change the gameplay random sequence */
  rng2: () => number;
  readonly pos: Pose = READY.slice();
  readonly vel: number[] = new Array(N_CH).fill(0);
  readonly goal: Pose = READY.slice();
  private readonly base: Pose = READY.slice();
  moodEnd = -9;
  readonly goalS: Pose = READY.slice(); // eased goal that the springs chase
  readonly add: Pose = new Array(N_CH).fill(0);
  readonly out: Pose = READY.slice();
  readonly ex = newExtra();
  readonly face: FaceParams = { lidL: 1, lidR: 1, squint: 0, browL: 0, browR: 0, tiltL: 0, tiltR: 0, open: 0, smile: 0, round: 0, tongue: 0, blush: 0, sneer: 0 };
  eyeYaw = 0; eyePitch = 0;
  sec = new Secondary(); balance = new Balance(); readonly look = new Look();
  pending: ShotPrediction | null = null; shotT = 0;
  tx = 0; nextWander = 0; feintUntil = 0; feintDir = 0;
  moodCur: Mood = 'idle'; moodT = 0; moodBlend = 0;
  plantW = { x: 1, v: 0 }; plantGoal = 1; stanceW = { x: 0.26, v: 0 };
  feet: Foot[] = [0, 1].map(newFoot);
  footW = [v(), v()]; handW = [v(), v()];
  // IK history belongs to this skeleton. The shooter runs the same solver just before us.
  readonly bendHints = [v(), v(), v(), v()];
  readonly palmTwist = [0, 0];
  blinkAt = 2; blinkT = -1; idleW = 1;
  tenseW = 0; impact = 0; surprise = 0; lastResult: string | null = null;
  lookT = v();
  /** hand targets are authored for the cartoon's long arms; scale them about the shoulder for other bodies */
  /** this body's proportions (D is a shared global, re-bound whenever this brain runs) */
  readonly dims = { ...D };
  /** scales the goal easing (the shooter's whip wants a snappier onset) */
  easeK = 1; lookGain = 1;
  bindDims() { Object.assign(D, this.dims); }
  /** optional fixed gaze target (shooter) */
  lookFixed: THREE.Vector3 | null = null;
  readonly armScale = (D.upper + D.fore) / (D0.upper + D0.fore);
  customColliders = false;
  fid = { k: -1, t0: 0, dur: 0, next: 2.5 };
  readonly caps: Capsule[] = [];
  readonly prevMid: THREE.Vector3[] = [];

  level: keyof typeof LEVEL = 'medel'; ballPhase: string = 'hidden';
  moodVar = 0; moodBig = false; lockVar = false; lastVar: Record<string, number> = {};
  capturedMood: Mood = 'idle';
  exactRead = false; // Keeper lab only. Keep the reaction delay and physical limits.
  heldBall: THREE.Vector3 | null = null; // set by the game while she holds a caught ball (world position)
  watchT = 0; // s she has watched the shooter line up this ball
  read = 0; // 0..1: how well she has read the coming shot (see readAfter)

  constructor(readonly sk: Skeleton, private readonly seed = 7, readonly style: 'cartoon' | 'anna' = 'cartoon') {
    this.rng = mulberry(seed); this.rng2 = mulberry(seed * 7919 + 13);
    sk.pelvis.rotation.order = 'YXZ'; [sk.spine, sk.chest].forEach((j) => { j.rotation.order = 'YXZ'; });
    CAP_PARTS.forEach((p, i) => { this.caps.push({ a: v(), b: v(), r: CAP_RADII[i], part: p, vel: v() }); this.prevMid.push(v()); });
    this.nextWander = 0.5;
    this.applyRig(0);
  }

  // ---- gameplay hooks ----
  shot(p: ShotPrediction) {
    this.pending = p; this.lastResult = null; this.shots++;
    this.fresh = true; // the ball is at the release point in the next update: that is s = 0
  }
  touched(e: { point: THREE.Vector3; part: Capsule['part'] }) {
    this.impact = 0.45; this.surprise = 0.5;
    const k = e.part === 'hand' || e.part === 'arm' ? 1 : e.part === 'foot' || e.part === 'leg' ? 0.6 : 0.9;
    this.vel[CH.pel + 1] -= 0.9 * k; this.vel[CH.tor] += 1.8 * k; this.vel[CH.head] -= 1.2 * k;
    for (const o of [CH.hp0, CH.hp1]) { this.vel[o + 2] -= 3.2 * k; this.vel[o + 1] += 1.2 * k; }
  }
  outcome(r: string) { this.lastResult = r; }
  updateColliders(dt: number) { updateColliders(this, dt); }
  applyRig(dt: number, f?: KeeperFrame) { this.bindDims(); applyRig(this, dt, f); }
  rootYaw() { return this.pos[CH.yaw]; }

  // ---- main update ----
  update(dt: number, f: KeeperFrame) {
    dt = Math.min(Math.max(dt, 1e-4), 1 / 20); this.bindDims();
    this.t += dt;
    this.level = f.level; this.ballPhase = f.ball?.phase ?? 'hidden';
    // watching the shooter aim builds her read; a new ball (or a put-down drag) starts over, a shot in flight keeps it
    if (this.ballPhase === 'drag') this.watchT += dt;
    else if (this.ballPhase === 'hidden' || this.ballPhase === 'ready') this.watchT = 0;
    if (this.ballPhase !== 'flying' && this.ballPhase !== 'done') this.read = readAfter(this.watchT) * LEVEL[f.level].readK;
    const lp = withRead(LEVEL[f.level], this.read), boost = skillBoost(f.goals);
    resetExtra(this.ex); this.add.fill(0);
    for (let i = 0; i < N_CH; i++) this.goal[i] = READY[i];

    if (f.mood !== this.moodCur) this.setMood(f.mood);
    const moodOn = this.phase === 'ready' && this.moodCur !== 'idle';
    if (this.moodT > 0 && !moodOn) this.moodEnd = this.t;
    this.easeK = FX.sec && (moodOn || this.t - this.moodEnd < 0.35) ? 2.2 : 1;
    this.moodT = moodOn ? this.moodT + dt : 0;
    this.moodBlend = lerp(this.moodBlend, moodOn ? 1 : 0, 1 - Math.exp(-dt * 10));

    let kappa = 1; let plantGoal = 1; let lateralFree = true;
    if (this.fresh) { this.fresh = false; this.shotT = this.t; if (this.phase !== 'save') { this.plan = null; this.phase = 'react'; } }
    const s = this.t - this.shotT;
    this.tenseW += ((f.aim ? 1 : 0) - this.tenseW) * (1 - Math.exp(-dt * 4));

    if (this.phase === 'save') {
      kappa = 1.6; lateralFree = false; alertGoal(this, 1);
      if (s >= this.plan!.tEnd && s > 0) this.endSave();
    } else {
      if (moodOn) {
        if (FX.sec) stanceGoal(this, f); // base to ramp from (a mood script only overrides some channels)
        if (FX.sec) for (let i = 0; i < N_CH; i++) this.base[i] = this.goal[i];
        if (this.style === 'anna') annaMood(this.moodCur, this.moodT, this.moodVar, this.moodBig, this.goal, this.add, this.ex); else moodPose(this.moodCur, this.moodT, this.goal, this.add, this.ex);
        // A captured reaction already acts out the mood. Keep the face and
        // fingers, without layering a second jump, turn or knee drop under it.
        if (this.capturedMood === this.moodCur) {
          for (let i = 0; i < CH.fist0; i++) { this.goal[i] = FX.sec ? this.base[i] : READY[i]; this.add[i] = 0; }
          resetExtra(this.ex);
        }
        if (FX.sec) { const k = smooth(this.moodT / 0.3); for (let i = 0; i < N_CH; i++) { this.goal[i] = this.base[i] + (this.goal[i] - this.base[i]) * k; this.add[i] *= k; } }
        plantGoal = this.ex.plant; lateralFree = false; kappa = 1.15;
      }
      else { stanceGoal(this, f); if (this.phase === 'ready' && (!f.ball || f.ball.phase === 'hidden') && !f.aim) fidget(this); else this.fid.k = -1; }
      if (this.phase === 'react') {
        const ts = lp.react - boost * 0.04;
        kappa = 1.3; alertGoal(this, s / Math.max(0.05, lp.react));
        if (s >= ts && this.pending) {
          const p = this.pending; this.pending = null;
          const skill = this.exactRead ? { ...lp, err: 0, wrong: 0 } : lp;
          // its own stream per shot, so the read never depends on how many frames came before
          this.plan = planSave(p.path, p.onTarget, ts, this.x, this.z, skill, boost, mulberry(this.seed * 65537 + this.shots * 101));
          if (this.plan) { buildSave(this.plan, this); this.phase = 'save'; }
          else { this.phase = 'ready'; this.surprise = 0.3; }
        }
      }
    }
    this.x += this.vx * dt; this.z += this.vz * dt;
    const armed = this.ballPhase === 'ready' || this.ballPhase === 'drag';
    if (armed && !this.armed) {
      // its own stream per shot, so the choice never depends on the frame rate
      const r = mulberry(this.seed * 31337 + this.shots * 7919);
      const go = r() < lp.advance || this.shots === 0; // always on the first ball, so the player learns she does
      this.stepOut = go ? 0.8 + 0.6 * r() : 0;
    }
    this.armed = armed;
    if (armed) this.tz = KEEPER_HOME.z + this.stepOut;
    if (lateralFree) lateral(this, dt, f, lp.shuffle);
    else if (this.phase !== 'save') { /* standing still during moods */ this.vx *= Math.exp(-dt * 6); }
    if (this.phase !== 'save') {
      this.y = Math.max(this.ex.hop, this.y - 2.5 * dt);
      if (!lateralFree) { this.vz = 0; this.z += clamp(KEEPER_HOME.z - this.z, -0.7 * dt, 0.7 * dt); } // back to her line
    }

    // plant / unplant feet (capture where they are so there is no pop)
    if (plantGoal !== this.plantGoal) { if (plantGoal === 0) freeFeetFromWorld(this); else plantFeet(this); this.plantGoal = plantGoal; }
    springStep(this.plantW, this.plantGoal, 28, 1, dt);
    springStep(this.stanceW, this.ex.stanceW, 14, 1, dt);

    this.stepSprings(dt, kappa);
    breathe(this, dt, moodOn);
    this.act = null;
    if (this.phase === 'save') this.acting(dt, s);
    else {
      stepFeet(this, dt, plantGoal === 1);
      if (FX.balance) this.balance.update(this, dt, moodOn);
      this.sec.update(this, dt); this.sec.apply(this.out, this.secW(moodOn));
    }
    updateFace(this, dt, moodOn);
    this.impact = Math.max(0, this.impact - dt); this.surprise = Math.max(0, this.surprise - dt);
    this.applyRig(dt, f);
  }

  /** a save is under way: the body is the keyframes at time s, nothing else */
  private acting(dt: number, s: number) {
    const pl = this.plan!;
    const k = sample(pl.keys, s, this.actBuf); this.act = k;
    const o = this.out;
    this.vx = (k[F.PEL] - this.x) / dt; this.x = k[F.PEL]; this.y = 0; this.z = pl.z; this.vz = 0;
    for (let i = 0; i < 3; i++) { o[CH.tor + i] = k[F.TOR + i]; o[CH.head + i] = k[F.HEAD + i]; }
    for (let i = 0; i < 2; i++) { o[CH.fist0 + i] = k[F.FIST + i]; o[CH.pt0 + i] = 0; }
    this.idleW = 0;
  }

  /** she is back in the set position: hand the body back to the springs */
  private endSave() {
    const k = this.plan!.keys[this.plan!.keys.length - 1].v;
    this.x = k[F.PEL]; this.tx = this.x; this.vx = 0; this.y = 0; this.z = this.plan!.z; this.tz = KEEPER_HOME.z;
    for (let i = 0; i < CH.face; i++) { this.pos[i] = READY[i]; this.vel[i] = 0; this.goalS[i] = READY[i]; }
    for (let i = 0; i < 2; i++) this.footW[i].fromArray(k, F.FOOT + 3 * i);
    this.plantGoal = 1; this.plantW.x = 1; this.plantW.v = 0; plantFeet(this);
    this.sec = new Secondary(); this.balance = new Balance();
    this.phase = 'ready'; this.nextWander = this.t + 0.8;
    if (this.pending) this.phase = 'react';
  }

  /** pose channels chase the (eased) goals with their springs */
  stepSprings(dt: number, kappa: number) {
    for (let i = 0; i < N_CH; i++) {
      const sp = SPRING[i], st = { x: this.pos[i], v: this.vel[i] };
      let g = this.goal[i];
      if (FX.sec && EASE[i] > 0) { this.goalS[i] += (g - this.goalS[i]) * (1 - Math.exp(-dt / (EASE[i] * this.easeK))); g = this.goalS[i]; } else this.goalS[i] = g;
      springStep(st, g, sp[0] * kappa, sp[1], dt);
      this.pos[i] = st.x; this.vel[i] = st.v;
    }
  }

  /** a new mood from the game: pick a (non-repeating) Anna script variant */
  private setMood(m: Mood) {
    this.moodCur = m; this.moodT = 0;
    if (m !== 'idle' && this.style === 'anna' && !this.lockVar) {
      const n = VARIANTS[m]; let k = Math.floor(this.rng() * n); if (k === this.lastVar[m]) k = (k + 1) % n; this.lastVar[m] = k; this.moodVar = k;
      const pl = this.plan; this.moodBig = m === 'cheer' ? !!pl && (pl.lateral || pl.action === 'jump' || Math.abs(pl.P.x) > 1.0) : m === 'sad' ? this.lastResult === 'corner' : false;
    }
  }
  /** how strongly the follow-through springs act (not on scripted mood poses, which already have their own timing) */
  private secW(moodOn: boolean) { return moodOn ? 0.5 : 1; }
}
