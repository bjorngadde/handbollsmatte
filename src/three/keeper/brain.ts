import * as THREE from 'three';
import type { Capsule, KeeperFrame, Mood, ShotPrediction } from '../types';
import { CAM_HOME, KEEPER_HOME } from '../constants';
import { CH, FACE_IDX, N_CH, READY, SPRING, type Pose } from './poses';
import { D, D0, type Skeleton } from './skeleton';
import { G, LEVEL, planSave, rampG, skillBoost, type Plan } from './plan';
import { basisYZ, clamp, easeOut, lerp, mulberry, smooth, smoother, springStep, twoBone } from './math';
import { moodPose, newExtra, resetExtra, put } from './moods';
import { annaMood, VARIANTS } from './moodsAnna';
import { savePose } from './saves';
import { FACE_KEYS, type FaceParams } from './visuals';
import { HEAD_C } from './geo';

type Phase = 'ready' | 'react' | 'crouch' | 'air' | 'land' | 'recover';
interface Foot { x: number; z: number; yaw: number; swing: number; fx: number; fz: number; tx: number; tz: number; lift: number }

const v = () => new THREE.Vector3();
const _a = v(), _b = v(), _c = v(), _d = v(), _e = v(), _f = v(), _g = v();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion();
const _eu = new THREE.Euler(), _m = new THREE.Matrix4();
const CAMERA = CAM_HOME.pos;
const NET = new THREE.Vector3(0, 1.0, -1);

/**
 * The keeper's "mind and body": a state machine (ready / save / mood), critically-damped pose springs, procedural layers,
 * two-bone IK and colliders. Works on a plain joint hierarchy (no rendering), so Node can run it headless.
 */
export class KeeperBrain {
  t = 0;
  x = 0; y = 0; z = KEEPER_HOME.z; vx = 0; vy = 0;
  phase: Phase = 'ready';
  plan: Plan | null = null;
  rng: () => number;
  readonly pos: Pose = READY.slice();
  readonly vel: number[] = new Array(N_CH).fill(0);
  readonly goal: Pose = READY.slice();
  readonly add: Pose = new Array(N_CH).fill(0);
  readonly out: Pose = READY.slice();
  readonly ex = newExtra();
  readonly face: FaceParams = { lidL: 1, lidR: 1, squint: 0, browL: 0, browR: 0, tiltL: 0, tiltR: 0, open: 0, smile: 0, round: 0, tongue: 0, blush: 0, sneer: 0 };
  eyeYaw = 0; eyePitch = 0;
  private pending: ShotPrediction | null = null; private shotT = 0; private landT = 0; private recT = 0; private reachStarted = false;
  private tx = 0; private nextWander = 0; private feintUntil = 0; private feintDir = 0;
  private moodCur: Mood = 'idle'; private moodT = 0; private moodBlend = 0;
  private plantW = { x: 1, v: 0 }; private plantGoal = 1; private stanceW = { x: 0.26, v: 0 };
  private feet: Foot[] = [0, 1].map((i) => ({ x: (i ? 1 : -1) * 0.26, z: KEEPER_HOME.z + 0.05, yaw: 0, swing: -1, fx: 0, fz: 0, tx: 0, tz: 0, lift: 0 }));
  private footW = [v(), v()]; private handW = [v(), v()]; private handStart = [v(), v()]; private footStart = [v(), v()];
  private blinkAt = 2; private blinkT = -1; private idleW = 1;
  private tenseW = 0; private impact = 0; private surprise = 0; private lastResult: string | null = null;
  private lookT = v();
  /** hand targets are authored for the cartoon's long arms; scale them about the shoulder for other bodies */
  readonly armScale = (D.upper + D.fore) / (D0.upper + D0.fore);
  customColliders = false;
  private fid = { k: -1, t0: 0, dur: 0, next: 2.5 };
  readonly caps: Capsule[] = [];
  readonly prevMid: THREE.Vector3[] = [];

  moodVar = 0; moodBig = false; lockVar = false; private lastVar: Record<string, number> = {};

  constructor(readonly sk: Skeleton, seed = 7, readonly style: 'cartoon' | 'anna' = 'cartoon') {
    this.rng = mulberry(seed);
    sk.pelvis.rotation.order = 'YXZ'; [sk.spine, sk.chest].forEach((j) => { j.rotation.order = 'YXZ'; });
    const parts: Capsule['part'][] = ['head', 'torso', 'arm', 'arm', 'hand', 'arm', 'arm', 'hand', 'leg', 'leg', 'foot', 'leg', 'leg', 'foot'];
    const radii = [0.125, 0.165, 0.056, 0.048, 0.078, 0.056, 0.048, 0.078, 0.09, 0.064, 0.066, 0.09, 0.064, 0.066];
    parts.forEach((p, i) => { this.caps.push({ a: v(), b: v(), r: radii[i], part: p, vel: v() }); this.prevMid.push(v()); });
    this.nextWander = 0.5;
    this.applyRig(0);
  }

  // ---- gameplay hooks ----
  shot(p: ShotPrediction) {
    this.pending = p; this.shotT = this.t; this.plan = null; this.reachStarted = false; this.lastResult = null;
    if (this.phase === 'ready' || this.phase === 'recover') { this.phase = 'react'; }
  }
  touched(e: { point: THREE.Vector3; part: Capsule['part'] }) {
    this.impact = 0.45; this.surprise = 0.5;
    const k = e.part === 'hand' || e.part === 'arm' ? 1 : e.part === 'foot' || e.part === 'leg' ? 0.6 : 0.9;
    this.vel[CH.pel + 1] -= 0.9 * k; this.vel[CH.tor] += 1.8 * k; this.vel[CH.head] -= 1.2 * k;
    for (const o of [CH.hp0, CH.hp1]) { this.vel[o + 2] -= 3.2 * k; this.vel[o + 1] += 1.2 * k; }
  }
  outcome(r: string) { this.lastResult = r; }

  // ---- main update ----
  update(dt: number, f: KeeperFrame) {
    dt = Math.min(Math.max(dt, 1e-4), 1 / 20);
    this.t += dt;
    const lp = LEVEL[f.level], boost = skillBoost(f.goals);
    resetExtra(this.ex); this.add.fill(0);
    for (let i = 0; i < N_CH; i++) this.goal[i] = READY[i];

    if (f.mood !== this.moodCur) {
      this.moodCur = f.mood; this.moodT = 0;
      if (f.mood !== 'idle' && this.style === 'anna' && !this.lockVar) {
        const n = VARIANTS[f.mood]; let k = Math.floor(this.rng() * n); if (k === this.lastVar[f.mood]) k = (k + 1) % n; this.lastVar[f.mood] = k; this.moodVar = k;
        const pl = this.plan; this.moodBig = f.mood === 'cheer' ? !!pl && (pl.lateral || pl.type === 'star' || pl.type === 'high' || Math.abs(pl.P.x) > 1.0) : f.mood === 'sad' ? this.lastResult === 'corner' : false;
      }
    }
    const moodOn = this.phase === 'ready' && this.moodCur !== 'idle';
    this.moodT = moodOn ? this.moodT + dt : 0;
    this.moodBlend = lerp(this.moodBlend, moodOn ? 1 : 0, 1 - Math.exp(-dt * 10));

    let kappa = 1; let plantGoal = 1; let lateralFree = true;
    const s = this.t - this.shotT;
    this.tenseW += ((f.aim ? 1 : 0) - this.tenseW) * (1 - Math.exp(-dt * 4));

    switch (this.phase) {
      case 'ready': case 'react': {
        if (moodOn) { if (this.style === 'anna') annaMood(this.moodCur, this.moodT, this.moodVar, this.moodBig, this.goal, this.add, this.ex); else moodPose(this.moodCur, this.moodT, this.goal, this.add, this.ex); plantGoal = this.ex.plant; lateralFree = false; kappa = 1.15; }
        else { this.stanceGoal(f, lp.shuffle, boost); if (this.phase === 'ready' && (!f.ball || f.ball.phase === 'hidden') && !f.aim) this.fidget(); else this.fid.k = -1; }
        if (this.phase === 'react') {
          kappa = 1.3; this.alertGoal(s / Math.max(0.05, lp.react));
          if (s >= lp.react - boost * 0.04 && this.pending) {
            const p = this.pending; this.pending = null;
            this.plan = planSave(p.path, p.onTarget, s, this.x, this.vx, this.z, this.armScale === 1 ? lp : { ...lp, reach: lp.reach * this.armScale }, boost, this.rng);
            if (this.plan) this.phase = 'crouch'; else { this.phase = 'ready'; this.surprise = 0.3; }
          }
        }
        break;
      }
      case 'crouch': {
        const pl = this.plan!; kappa = 1.7; lateralFree = false;
        savePose(pl, 'crouch', s - pl.tC, this.goal);
        if (pl.wrong) this.vx += (-pl.side * 0.9 - this.vx) * Math.min(1, dt * 10); else this.vx *= Math.exp(-dt * 8);
        if (s >= pl.tPush) { this.phase = 'air'; this.vy = pl.vy; this.vx = 0; }
        break;
      }
      case 'air': {
        const pl = this.plan!; kappa = 1.9; plantGoal = pl.type === 'flinch' ? 1 : 0; lateralFree = false;
        savePose(pl, 'air', 0, this.goal);
        const tau = s - pl.tPush;
        this.vx = pl.vx * Math.min(1, tau / 0.12);
        if (pl.vy > 0) { this.vy -= G * dt; this.y += this.vy * dt; if (this.y <= 0 && this.vy < 0) { this.y = 0; this.vy = 0; this.land(); } }
        else if (s >= pl.tLand) this.land();
        // after contact the limbs relax towards the flight pose
        break;
      }
      case 'land': {
        const pl = this.plan!; kappa = 1.6; plantGoal = 0; lateralFree = false;
        savePose(pl, 'land', 0, this.goal);
        this.vx -= Math.sign(this.vx) * Math.min(Math.abs(this.vx), 13 * dt);
        if (this.t - this.landT > (pl.type === 'lowSide' || pl.type === 'sideHigh' ? 0.42 : 0.2)) { this.phase = 'recover'; this.recT = this.t; }
        break;
      }
      case 'recover': {
        const pl = this.plan!; const tl = this.t - this.recT; kappa = 1.2; lateralFree = false;
        savePose(pl, 'recover', tl, this.goal);
        this.vx -= Math.sign(this.vx) * Math.min(Math.abs(this.vx), 13 * dt);
        plantGoal = tl > 0.45 ? 1 : 0;
        if (tl > 0.62) { this.phase = 'ready'; this.tx = 0; this.nextWander = this.t + 0.8; }
        break;
      }
    }
    this.x += this.vx * dt;
    if (lateralFree) this.lateral(dt, f, lp.shuffle);
    else if (this.phase === 'ready' || this.phase === 'react' || this.phase === 'recover') { /* standing still during moods */ this.vx *= Math.exp(-dt * 6); }
    if (this.phase === 'ready' || this.phase === 'react') this.y = this.ex.hop;
    if (this.phase === 'recover') this.y = 0;

    // plant / unplant feet (capture where they are so there is no pop)
    if (plantGoal !== this.plantGoal) {
      if (plantGoal === 0) this.freeFeetFromWorld();
      else for (let i = 0; i < 2; i++) { const ft = this.feet[i]; ft.x = this.footW[i].x; ft.z = this.footW[i].z; ft.swing = -1; ft.yaw = this.rootYaw() + (i ? 0.14 : -0.14); }
      this.plantGoal = plantGoal;
    }
    springStep(this.plantW, this.plantGoal, 28, 1, dt);
    springStep(this.stanceW, this.ex.stanceW, 14, 1, dt);

    // springs
    for (let i = 0; i < N_CH; i++) {
      const sp = SPRING[i], st = { x: this.pos[i], v: this.vel[i] };
      springStep(st, this.goal[i], sp[0] * kappa, sp[1], dt);
      this.pos[i] = st.x; this.vel[i] = st.v;
    }
    this.stepFeet(dt, plantGoal === 1);
    this.layers(dt, f, moodOn);
    this.face_(dt, f, moodOn);
    this.impact = Math.max(0, this.impact - dt); this.surprise = Math.max(0, this.surprise - dt);
    this.applyRig(dt, f);
  }

  private rootYaw() { return this.pos[CH.yaw]; }
  private land() {
    this.phase = 'land'; this.landT = this.t; this.y = 0; this.vy = 0;
    this.vel[CH.pel + 1] -= this.plan!.lateral ? 1.0 : 1.8; this.vel[CH.tor] += 1.2; this.impact = 0.3;
  }
  private freeFeetFromWorld() {
    // initialise the free-foot springs at the actual current pelvis-frame positions
    this.sk.pelvis.updateMatrixWorld(true); _m.copy(this.sk.pelvis.matrixWorld).invert();
    for (let i = 0; i < 2; i++) { _a.copy(this.footW[i]); _a.y = Math.max(_a.y, D.ankle); _a.applyMatrix4(_m); const o = i ? CH.fp1 : CH.fp0; this.pos[o] = _a.x; this.pos[o + 1] = _a.y; this.pos[o + 2] = _a.z; this.vel[o] = this.vel[o + 1] = this.vel[o + 2] = 0; }
  }

  /** Where he wants to stand, how he holds himself: ready stance, tension, feints. */
  private stanceGoal(f: KeeperFrame, _sh: number, boost: number) {
    const g = this.goal, T = this.tenseW;
    put(g, {
      pel: [0, READY[CH.pel + 1] - 0.05 * T, READY[CH.pel + 2] + 0.02 * T], tor: [READY[CH.tor] + 0.14 * T, 0, 0],
      hp0: [-0.5 - 0.1 * T, 0.84 + 0.08 * T, 0.28], hp1: [0.5 + 0.1 * T, 0.84 + 0.08 * T, 0.28],
    }, {
      browL: -0.3 * T, browR: -0.3 * T, tiltL: -0.25 - 0.55 * T, tiltR: -0.25 - 0.55 * T, smile: 0.25 - 0.6 * T, lidL: 0.88 + 0.05 * T, lidR: 0.88 + 0.05 * T, squint: 0.2 * T,
    });
    this.ex.stanceW = 0.26 + 0.05 * T;
    void f; void boost;
    // a feint: lean one way with the shoulders, then come back
    if (this.t < this.feintUntil) { const k = Math.sin(Math.PI * (1 - (this.feintUntil - this.t) / 0.55)); g[CH.pelR + 2] = -this.feintDir * 0.18 * k; g[CH.tor + 2] = -this.feintDir * 0.12 * k; g[CH.pel] = this.feintDir * 0.12 * k; }
  }
  /** No ball around (player is thinking): a lively, relaxed-but-alert keeper, not one standing at attention. */
  private fidget() {
    const F = this.fid, g = this.goal, a = this.add, t = this.t;
    if (F.k < 0 && t > F.next) { F.k = Math.floor(this.rng() * 5); F.t0 = t; F.dur = [1.4, 1.8, 2.6, 1.5, 2.0][F.k]; }
    if (F.k >= 0 && t > F.t0 + F.dur) { F.k = -1; F.next = t + 1.5 + this.rng() * 2.5; }
    if (F.k < 0) return;
    const u = t - F.t0, inside = u > 0.12 && u < F.dur - 0.12, S = (h: number) => Math.sin(u * Math.PI * 2 * h);
    switch (F.k) {
      case 0: // shake out the arms
        if (inside) put(g, { hp0: [-0.3, 0.12, 0.18], hp1: [0.3, 0.12, 0.18], hl0: [-0.8, -0.5, -0.3], hl1: [0.8, -0.5, -0.3], tor: [0.28, 0, 0] }, { smile: 0.6, lidL: 0.7, lidR: 0.7 });
        a[CH.hp0 + 1] += S(7) * 0.05; a[CH.hp1 + 1] -= S(7) * 0.05; a[CH.pel + 1] += S(3.5) * 0.015;
        break;
      case 1: // stretch up, big yawn
        if (inside) put(g, { pel: [0, 0.96, -0.02], hp0: [-0.2, 1.2, -0.02], hp1: [0.2, 1.2, -0.02], hq0: [0.8, 0, 0], hq1: [-0.8, 0, 0], tor: [-0.22, 0, 0], head: [-0.4, 0, 0] }, { open: 0.9, lidL: 0.15, lidR: 0.15, smile: 0, browL: 0.7, browR: 0.7 });
        break;
      case 2: // glance around
        a[CH.head + 1] += Math.sin((u / F.dur) * Math.PI * 2) * 0.9; a[CH.tor + 1] += Math.sin((u / F.dur) * Math.PI * 2 - 0.4) * 0.3; a[CH.head] += 0.05;
        break;
      case 3: // little bounces on the spot, fists up
        a[CH.pel + 1] += Math.max(0, S(2.4)) * 0.06; a[CH.hp0 + 1] += S(2.4) * 0.05; a[CH.hp1 + 1] += S(2.4) * 0.05;
        if (inside) put(g, { hp0: [-0.38, 0.6, 0.3], hp1: [0.38, 0.6, 0.3], fist0: 1, fist1: 1 }, { smile: 0.7 });
        break;
      default: // shoulder roll / arm swings
        a[CH.hp0] += S(0.9) * 0.1; a[CH.hp1] += S(0.9) * 0.1; a[CH.hp0 + 1] += Math.cos(u * 5.6) * 0.07; a[CH.hp1 + 1] += Math.cos(u * 5.6 + 3) * 0.07;
        a[CH.tor + 2] += S(0.9) * 0.07; a[CH.pelR + 2] += S(0.9) * 0.05;
        if (inside) put(g, { hp0: [-0.4, 0.45, 0.2], hp1: [0.4, 0.45, 0.2] }, { smile: 0.6 });
    }
  }
  /** Reading the shot: gets lower and sets himself, leaning towards where it is going. */
  private alertGoal(k: number) {
    const g = this.goal, a = smooth(k);
    g[CH.pel + 1] -= 0.06 * a; g[CH.tor] += 0.1 * a; g[CH.head] -= 0.05 * a;
    const p = this.pending; if (p) { const d = clamp((p.cross.x - this.x) / 1.5, -1, 1) * a; g[CH.pelR + 2] = -d * 0.1; g[CH.pel] = d * 0.06; }
    g[FACE_IDX.tiltL] = -0.8; g[FACE_IDX.tiltR] = -0.8; g[FACE_IDX.lidL] = 1; g[FACE_IDX.lidR] = 1; g[FACE_IDX.smile] = -0.1;
  }

  private lateral(dt: number, f: KeeperFrame, vmax: number) {
    const lvl = f.level;
    if (f.aim) {
      this.tx = clamp(f.aim.x * 0.5, -0.9, 0.9) * (lvl === 'latt' ? 0.7 : 1);
      if (lvl === 'svar' && this.t > this.feintUntil + 0.8 && this.rng() < dt * 0.5) { this.feintUntil = this.t + 0.55; this.feintDir = this.rng() < 0.5 ? -1 : 1; this.tx += this.feintDir * 0.3; }
    } else if (this.t > this.nextWander) {
      this.tx = clamp((this.rng() - 0.5) * 0.9, -0.45, 0.45); this.nextWander = this.t + 1.3 + this.rng() * 1.6;
    }
    const want = clamp((this.tx - this.x) * 5, -vmax * (f.aim ? 0.8 : 0.45), vmax * (f.aim ? 0.8 : 0.45));
    const dv = clamp(want - this.vx, -9 * dt, 9 * dt);
    this.vx += dv;
    if (Math.abs(this.tx - this.x) < 0.015 && Math.abs(this.vx) < 0.05) this.vx = 0;
  }

  /** Foot stepping: planted feet stay put; the body's shuffle triggers real alternating steps. */
  private stepFeet(dt: number, active: boolean) {
    const yaw = this.rootYaw(), rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = Math.sin(yaw), fz = Math.cos(yaw);
    const W = this.stanceW.x;
    const anySwing = this.feet.some((ft) => ft.swing >= 0);
    let worst = -1, we = 0.075;
    this.feet.forEach((ft, i) => {
      const sgn = i ? 1 : -1;
      const dx = this.x + rx * sgn * W + fx * 0.05 + this.vx * 0.09, dz = this.z + rz * sgn * W + fz * 0.05;
      ft.tx = dx; ft.tz = dz;
      if (ft.swing >= 0) {
        ft.swing += dt / 0.13;
        const u = Math.min(1, ft.swing), e = smoother(u);
        ft.lift = Math.sin(Math.PI * u) * 0.075;
        const tgx = dx + this.vx * 0.05, tgz = dz;
        ft.x = lerp(ft.fx, tgx, e); ft.z = lerp(ft.fz, tgz, e);
        if (u >= 1) { ft.swing = -1; ft.lift = 0; }
      } else {
        ft.lift = 0;
        const e = Math.hypot(ft.x - dx, ft.z - dz); if (e > we) { we = e; worst = i; }
      }
      ft.yaw = lerp(ft.yaw, yaw + sgn * 0.14, 1 - Math.exp(-dt * 12));
    });
    if (active && worst >= 0 && !anySwing) { const ft = this.feet[worst]; ft.swing = 0; ft.fx = ft.x; ft.fz = ft.z; }
  }

  /** Procedural layers on top of the sprung pose: breathing, bounce, weight shift, hand sway, inertia, impacts. */
  private layers(dt: number, f: KeeperFrame, moodOn: boolean) {
    const o = this.out, p = this.pos, a = this.add, t = this.t;
    for (let i = 0; i < N_CH; i++) o[i] = p[i] + a[i];
    const iw = this.idleW += ((this.phase === 'ready' && !moodOn ? 1 : this.phase === 'react' ? 0.8 : 0) - this.idleW) * (1 - Math.exp(-dt * 8));
    const T = this.tenseW, bounce = Math.sin(t * Math.PI * 2 * (2.2 + 0.8 * T));
    o[CH.pel + 1] += iw * (0.016 + 0.01 * T) * bounce;
    o[CH.tor] += iw * (0.012 * Math.sin(t * 2.5) - 0.01 * bounce);
    o[CH.pel] += iw * 0.035 * Math.sin(t * 1.9); o[CH.pelR + 2] += iw * 0.04 * Math.sin(t * 1.9 + 0.6);
    for (let i = 0; i < 2; i++) {
      const h = i ? CH.hp1 : CH.hp0;
      o[h + 1] += iw * (0.03 * Math.sin(t * 5.1 + i * 1.7) + 0.012 * bounce);
      o[h] += iw * 0.015 * Math.sin(t * 3.3 + i);
      o[h] -= this.vx * 0.05 * (1 - Math.abs(p[CH.yaw]) / 3.2);
    }
    o[CH.pelR + 2] -= this.vx * 0.045; o[CH.tor + 2] -= this.vx * 0.02;
    o[CH.head] += 0.04 * Math.sin(t * 1.3);
    // sprung hands overshoot on the bounce (secondary follow-through is in the spring damping)
    void f;
  }

  private face_(dt: number, f: KeeperFrame, moodOn: boolean) {
    const o = this.out, fc = this.face as unknown as Record<string, number>;
    // blinking
    if (this.blinkT < 0 && this.t > this.blinkAt) { this.blinkT = 0; }
    let blink = 0;
    if (this.blinkT >= 0) { this.blinkT += dt; const u = this.blinkT / 0.16; blink = Math.sin(Math.min(1, u) * Math.PI); if (u >= 1) { this.blinkT = -1; this.blinkAt = this.t + 2 + this.rng() * 3.5; } }
    // surprise / impact flash
    if (this.surprise > 0) { const k = Math.min(1, this.surprise * 3); o[FACE_IDX.round] += 0.9 * k; o[FACE_IDX.open] += 0.2 * k; o[FACE_IDX.browL] += 0.8 * k; o[FACE_IDX.browR] += 0.8 * k; o[FACE_IDX.lidL] += 0.2 * k; o[FACE_IDX.lidR] += 0.2 * k; o[FACE_IDX.smile] -= 0.5 * k; }
    // outcome faces while still on the ground
    if (!moodOn && this.lastResult && this.phase !== 'ready') {
      const bad = this.lastResult === 'goal' || this.lastResult === 'corner';
      if (bad) { o[FACE_IDX.round] = 0.8; o[FACE_IDX.browL] = o[FACE_IDX.browR] = 0.7; o[FACE_IDX.tiltL] = o[FACE_IDX.tiltR] = 0.8; o[FACE_IDX.smile] = -0.5; }
      else if (this.lastResult === 'save') { o[FACE_IDX.smile] = 0.9; o[FACE_IDX.open] = 0.7; o[FACE_IDX.squint] = 0.6; o[FACE_IDX.lidL] = o[FACE_IDX.lidR] = 0.5; }
    }
    FACE_KEYS.forEach((k, i) => { fc[k] = o[CH.face + i]; });
    fc.lidL *= 1 - blink; fc.lidR *= 1 - blink;
    fc.open = clamp(fc.open, 0, 1.1); fc.round = clamp(fc.round, 0, 1); fc.tongue = clamp(fc.tongue, 0, 1.1);
    void f;
  }

  // ---- IK + joints ----
  private lookTarget(f: KeeperFrame | undefined, out: THREE.Vector3) {
    const l = this.ex.look, ball = f?.ball;
    if (this.phase !== 'ready' && this.phase !== 'recover' && ball) return out.copy(ball.pos);
    if (l === 'camera') return out.copy(CAMERA);
    if (l === 'net') return out.copy(NET);
    if (l === 'down') return out.set(this.x, 0.1, this.z + 1.2);
    if (this.plan && this.phase !== 'ready') return out.copy(this.plan.P);
    if (f?.aim) return out.copy(f.aim);
    if (ball && ball.phase !== 'hidden') return out.copy(ball.pos);
    return out.copy(CAMERA);
  }

  applyRig(dt: number, f?: KeeperFrame) {
    const sk = this.sk, o = this.out, ex = this.ex;
    sk.root.position.set(this.x, this.y, this.z);
    sk.root.rotation.set(0, o[CH.yaw], 0);
    sk.pelvis.position.set(o[CH.pel], o[CH.pel + 1], o[CH.pel + 2]);
    sk.pelvis.rotation.set(o[CH.pelR], o[CH.pelR + 1], o[CH.pelR + 2]);
    sk.spine.rotation.set(o[CH.tor] * 0.4, o[CH.tor + 1] * 0.4, o[CH.tor + 2] * 0.4);
    sk.chest.rotation.set(o[CH.tor] * 0.6, o[CH.tor + 1] * 0.6, o[CH.tor + 2] * 0.6);
    // head look-at: eyes first, the head follows part of the way
    this.lookTarget(f, this.lookT);
    sk.root.updateMatrixWorld(true);
    let hy = 0, hp = 0;
    if (dt > 0 && (this.phase === 'ready' || this.phase === 'react' || this.phase === 'recover' || this.phase === 'crouch') && this.moodCur !== 'tease') {
      _a.copy(this.lookT); sk.head.worldToLocal(_a); _a.y -= 0.15;
      const yaw = Math.atan2(_a.x, _a.z), pitch = Math.atan2(_a.y, Math.hypot(_a.x, _a.z));
      hy = clamp(yaw, -1, 1) * 0.55; hp = clamp(pitch, -0.7, 0.7) * 0.5;
    }
    sk.neck.rotation.set((o[CH.head] - hp) * 0.4, (o[CH.head + 1] + hy) * 0.4, o[CH.head + 2] * 0.4);
    sk.head.rotation.set((o[CH.head] - hp) * 0.6, (o[CH.head + 1] + hy) * 0.6, o[CH.head + 2] * 0.6);
    sk.root.updateMatrixWorld(true);
    // eyes
    _a.copy(this.lookT); sk.head.worldToLocal(_a); _a.set(_a.x, _a.y - 0.15, _a.z - 0.1);
    const ey = clamp(Math.atan2(_a.x, _a.z), -0.5, 0.5), ep = clamp(Math.atan2(_a.y, Math.hypot(_a.x, _a.z)), -0.4, 0.4);
    this.eyeYaw += (ey - this.eyeYaw) * (dt > 0 ? 1 - Math.exp(-dt * 30) : 1); this.eyePitch += (ep - this.eyePitch) * (dt > 0 ? 1 - Math.exp(-dt * 30) : 1);

    const pelM = sk.pelvis.matrixWorld;
    sk.pelvis.getWorldQuaternion(_q4); // pelvis world rotation
    const s = this.t - this.shotT, pl = this.plan;
    const inSave = pl && (this.phase === 'air' || this.phase === 'crouch' || this.phase === 'land');
    // ---- arms ----
    for (let i = 0; i < 2; i++) {
      const h = i ? CH.hp1 : CH.hp0, q = i ? CH.hq1 : CH.hq0, l = i ? CH.hl1 : CH.hl0;
      sk.sh[i].getWorldPosition(_b);
      _c.set(o[h], o[h + 1], o[h + 2]).applyMatrix4(pelM); // hand target
      if (this.armScale !== 1) _c.sub(_b).multiplyScalar(this.armScale).add(_b);
      let wC = 0;
      if (pl && inSave && this.contactHand(pl, i, _d)) {
        const t0 = pl.tPush - 0.06, tEnd = pl.tC - 0.02;
        if (s >= t0) {
          if (!this.reachStarted && i === 0) { this.reachStarted = true; this.handStart[0].copy(this.handW[0]); this.handStart[1].copy(this.handW[1]); this.footStart[0].copy(this.footW[0]); this.footStart[1].copy(this.footW[1]); }
          const u = smoother((s - t0) / (tEnd - t0));
          _e.lerpVectors(this.handStart[i], _d, u);
          wC = smooth((s - t0) / 0.04) * (1 - smooth((s - pl.tC - 0.12) / 0.3));
          _c.lerp(_e, wC);
        }
      }
      this.handW[i].copy(_c);
      _e.set(o[l], o[l + 1], o[l + 2]).transformDirection(pelM);
      twoBone(_b, _c, _e, D.upper, D.fore, _q, _q2, _f);
      // _q: upper bone world rot, _q2: forearm world rot, _f: elbow world pos
      sk.chest.getWorldQuaternion(_q3); _q3.invert();
      sk.sh[i].quaternion.copy(_q3).multiply(_q);
      sk.el[i].quaternion.copy(_q).invert().multiply(_q2);
      // hand orientation: fingers continue the forearm, palm normal from the pose
      _g.subVectors(_c, _f).normalize().negate();
      _a.set(o[q], o[q + 1], o[q + 2]).transformDirection(pelM);
      basisYZ(_q3, _g, _a);
      sk.wr[i].quaternion.copy(_q2).invert().multiply(_q3);
    }
    sk.root.updateMatrixWorld(true);
    // ---- legs ----
    const pw = this.plantW.x;
    for (let i = 0; i < 2; i++) {
      const fp = i ? CH.fp1 : CH.fp0, fr = i ? CH.fr1 : CH.fr0, kp = i ? CH.kp1 : CH.kp0, ft = this.feet[i];
      _c.set(o[fp], o[fp + 1], o[fp + 2]).applyMatrix4(pelM); // free target
      // planted target
      const yaw = this.rootYaw(), fx = Math.sin(yaw), fz = Math.cos(yaw);
      _d.set(ft.x + fx * ex.kick[i], D.ankle + ft.lift + ex.kickLift[i], ft.z + fz * ex.kick[i]);
      let w = pw;
      if (pl && inSave && this.contactFoot(pl, i, _e)) {
        const t0 = pl.tPush - 0.04, tEnd = pl.tC - 0.02;
        if (s >= t0) {
          const u = smoother((s - t0) / (tEnd - t0)); _f.lerpVectors(this.footStart[i], _e, u);
          const wc = smooth((s - t0) / 0.05) * (1 - smooth((s - pl.tC - 0.12) / 0.3)); _c.lerp(_f, wc);
        }
      }
      _c.lerp(_d, clamp(w, 0, 1));
      this.footW[i].copy(_c);
      sk.hip[i].getWorldPosition(_b);
      _e.set(o[kp], o[kp + 1], o[kp + 2]).transformDirection(pelM);
      twoBone(_b, _c, _e, D.thigh, D.shin, _q, _q2);
      sk.pelvis.getWorldQuaternion(_q3); _q3.invert();
      sk.hip[i].quaternion.copy(_q3).multiply(_q);
      sk.kn[i].quaternion.copy(_q).invert().multiply(_q2);
      // foot orientation: free = relative to pelvis, planted = yaw in the world
      _eu.set(o[fr], o[fr + 1], o[fr + 2], 'YXZ'); _q3.setFromEuler(_eu); _q3.premultiply(_q4);
      _eu.set(0, ft.yaw + o[fr + 1] * 0.2, 0, 'YXZ'); _q.setFromEuler(_eu);
      _q3.slerp(_q, clamp(w, 0, 1));
      sk.an[i].quaternion.copy(_q2).invert().multiply(_q3);
    }
    sk.root.updateMatrixWorld(true);
  }

  /** Which world point should hand `i` reach for in this save (null = not a contact hand). */
  private contactHand(pl: Plan, i: number, out: THREE.Vector3): boolean {
    const near = (pl.side > 0 ? 1 : 0) === i, P = pl.P, sg = i ? 1 : -1;
    switch (pl.type) {
      case 'high': out.set(P.x + sg * 0.12, P.y + 0.02, P.z); return true;
      case 'mid': out.set(P.x + sg * 0.2, P.y, P.z); return true;
      case 'lowMid': out.set(P.x + sg * 0.16, Math.max(P.y, 0.08), P.z); return true;
      case 'sideHigh': if (near) { out.copy(P); return true; } return false;
      case 'lowSide': if (near) { out.set(P.x, Math.max(P.y + 0.08, 0.1), P.z); return true; } return false;
      default: return false;
    }
  }
  private contactFoot(pl: Plan, i: number, out: THREE.Vector3): boolean {
    if (pl.type !== 'lowSide' || (pl.side > 0 ? 1 : 0) !== i) return false;
    out.set(pl.P.x - pl.side * 0.1, Math.max(D.ankle, pl.P.y - 0.02), pl.P.z - 0.05); return true;
  }

  // ---- colliders ----
  updateColliders(dt: number) {
    const sk = this.sk, c = this.caps;
    const set = (k: number, a: THREE.Vector3, b: THREE.Vector3) => {
      const cp = c[k]; cp.a.copy(a); cp.b.copy(b);
      _a.addVectors(a, b).multiplyScalar(0.5);
      if (dt > 0) cp.vel!.subVectors(_a, this.prevMid[k]).divideScalar(dt); else cp.vel!.set(0, 0, 0);
      this.prevMid[k].copy(_a);
    };
    const A = new THREE.Vector3(), B = new THREE.Vector3();
    sk.head.localToWorld(A.copy(HEAD_C)); set(0, A, A);
    sk.pelvis.getWorldPosition(A); sk.chest.localToWorld(B.set(0, 0.22, 0)); set(1, A, B);
    for (let i = 0; i < 2; i++) {
      const k = 2 + i * 3;
      sk.sh[i].getWorldPosition(A); sk.el[i].getWorldPosition(B); set(k, A, B);
      sk.wr[i].getWorldPosition(B); sk.el[i].getWorldPosition(A); set(k + 1, A, B);
      sk.wr[i].getWorldPosition(A); sk.wr[i].localToWorld(B.set(0, -0.09, 0)); set(k + 2, A, B);
      const j = 8 + i * 3;
      sk.hip[i].getWorldPosition(A); sk.kn[i].getWorldPosition(B); set(j, A, B);
      sk.an[i].getWorldPosition(B); sk.kn[i].getWorldPosition(A); set(j + 1, A, B);
      sk.an[i].getWorldPosition(A); sk.an[i].localToWorld(B.set(0, -0.045, 0.17)); set(j + 2, A, B);
    }
  }
}
export { easeOut, rampG };
