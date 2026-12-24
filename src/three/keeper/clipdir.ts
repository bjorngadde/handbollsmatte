import * as THREE from 'three';
import type { Clip, ClipLayer } from '../character/clips';
import { clamp, smooth } from '../character/math';
import { FX } from './fx';
import { KEEPER_HOME } from '../constants';
import type { Mood } from '../types';
import { blockHand } from './saves';
import type { Plan } from './plan';
import type { KeeperBrain } from './brain';

// Each full-body save includes its landing and recovery. Short blocks stay on
// the procedural rig. In both cases the final bones drive the game colliders.
export class KeeperClips {
  private stage: 'none' | 'save' | 'step' = 'none';
  constructor(readonly layer: ClipLayer, public b: KeeperBrain) {}
  get stageName() { return this.stage; }
  saveName = '';

  /** before rig.update(): start / chain / end clips and place the layer's anchor */
  private prevBall = ''; private holdMood = 0; private mood: Mood = 'idle'; private moodClip = false; private idleOn = false;
  /** moods: a captured performance for the upper body (legs and pelvis stay procedural, planted); idles: additive weight shifts under the stance */
  private moods(L: ClipLayer, b: KeeperBrain) {
    const lib = L.lib, m = b.moodCur, up = { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 };
    const act = b.phase === 'ready' && m !== 'idle';
    // A reaction has no leg weights. Replacing a full-body clip immediately
    // would drop its pelvis and legs in one frame, even with a long blend.
    if (L.wc.pelvis > 0.02) return;
    if (m !== this.mood && (act || m === 'idle')) {
      this.mood = m;
      const names = m === 'sad' ? lib.names('react').filter((n) => /sad|disap|shrug|miss/.test(n) && !n.endsWith('~m'))
        : m === 'cheer' ? lib.names('celebrate') : [];
      if (act && FX.clips && names.length) {
        const directing = m === 'cheer' && !b.moodBig && lib.has('react_directing') && b.rng2() < 0.3;
        const name = directing ? 'react_directing' : names[Math.floor(b.rng2() * names.length)];
        L.play(name, { blend: 0.25, weights: up, rootGain: 0, fadeOut: 0.3, rate: 1.15, snap: true });
        this.moodClip = true; this.idleOn = false;
      } else if (this.moodClip) { L.stop(0.3); this.moodClip = false; }
    }
    // a reaction clip never outlives its moment: the mood ending, a new ball or a new shot fades it (0.3 s) back to the procedural stance
    const newBall = b.ballPhase === 'ready' && this.prevBall !== 'ready'; this.prevBall = b.ballPhase;
    if (this.moodClip && ((!act && L.time > this.holdMood) || newBall || b.pending || b.phase !== 'ready')) { L.stop(0.3); this.moodClip = false; }
    const c = L.cur; if (c && !this.moodClip && !this.idleOn && (c.info.category === 'react' || c.info.category === 'celebrate') && !L.fading) L.stop(0.3);
    if (!this.moodClip && !L.cur && FX.clips && b.phase === 'ready' && m === 'idle' && lib.names('idle').length) {
      L.play(lib.has('idle_keeper') ? 'idle_keeper' : lib.names('idle')[0], { additive: true, loop: true, pingpong: true, weights: { pelvis: 0, spine: 0.6, head: 0.35, armL: 0, armR: 0, legL: 0, legR: 0 }, snap: false, blend: 0 }); this.idleOn = true;
    }
    if (this.idleOn && (b.phase !== 'ready' || m !== 'idle' || b.tenseW > 0.5)) { L.stop(0.25); this.idleOn = false; }
  }
  private seen: Plan | null = null; private x0 = 0; private z0 = 0;
  pre(dt = 1 / 60) {
    const L = this.layer, b = this.b, pl = b.plan;
    b.stepMode = FX.clips && L.lib.has('step_side_r');
    if (this.stage === 'step') { this.stepTick(L, b); return; }
    if (b.pending && this.stage === 'none') {
      this.saveName = ''; this.miss = -1; this.missV = '';
    }
    if (this.stage === 'none') {
      L.anchor.x = b.x; L.anchor.z = b.z;
      if (b.phase === 'ready' && b.z !== KEEPER_HOME.z) b.z += clamp(KEEPER_HOME.z - b.z, -0.7 * dt, 0.7 * dt); // step back to the line
      L.anchor.yaw = b.rootYaw(); this.moods(L, b);
      b.capturedMood = this.moodClip ? this.mood : 'idle';
      if (FX.clips && pl && pl !== this.seen && b.phase === 'block' && b.t - b.shotT >= pl.tPush) {
        this.seen = pl;
        this.startSave(pl, dt);
      }
      if (b.stepMode && (!L.cur || this.idleOn) && b.phase === 'ready' && !b.pending && !this.moodClip && b.moodCur === 'idle' && Math.abs(b.tx - b.x) > 0.26 && L.time > this.stepCool) this.startStep(L, b);
      return;
    }
    if (!pl) { this.finish(true); return; }
    L.anchor.x = this.x0; L.anchor.z = this.z0;
    const offset = b.t - b.shotT - pl.tC;
    const w = FX.reachIK ? smooth((offset + 0.24) / 0.18) * (1 - smooth((offset - 0.035) / 0.16)) : 0;
    for (let i = 0; i < 2; i++) {
      const r = L.reach[i];
      r.max = this.over > 0.04 ? clamp(this.over + 0.15, 0.32, 1.1) : 0.32;
      r.w = blockHand(pl, i, r.t) ? w : 0;
    }
    L.feetLock = !pl.lateral || offset > 0.7;
    if (L.remaining <= 0.3) this.finish(false);
  }
  private over = 0;
  private stepDir = 0; private stepCool = 0;
  private startStep(L: ClipLayer, b: KeeperBrain) {
    const need = b.tx - b.x, dir = need > 0 ? 1 : -1, ad = Math.abs(need);
    const big = ad > 0.9 && b.rng2() < 0.5 && L.lib.has('step_side_b_l');
    // step_side_l has foot-twist glitches in its source; the _r clip (mirrored for steps to +x) is clean
    const c = big ? L.lib.forSide('step_side_b', dir as 1 | -1) : dir < 0 ? L.lib.get('step_side_r') : L.lib.pick('step_side_r', true); if (!c) return;
    const kx = clamp(ad / Math.max(0.3, Math.abs(c.dEnd.x)), 0.25, 1.1);
    this.stepDir = dir; this.x0 = b.x; this.z0 = b.z; this.stage = 'step';
    L.anchor.x = b.x; L.anchor.z = b.z; L.anchor.yaw = b.rootYaw();
    L.play(c.name.replace(/~m$/, ''), { mirror: c.name.endsWith('~m'), blend: 0.12, snap: true, weights: { pelvis: 1, spine: 0.5, head: 0.2, armL: 0, armR: 0, legL: 1, legR: 1 }, rootScale: { x: kx, z: 0, post: 1 }, rootGain: 1, fadeOut: 0.15 });
    L.feetLock = true; this.idleOn = false;
  }
  private stepTick(L: ClipLayer, b: KeeperBrain) {
    if (b.pending || b.phase !== 'ready' || b.moodCur !== 'idle' || !FX.clips) { this.endStep(true); return; } // a shot (or a mood) cancels the step at once
    L.anchor.x = this.x0; L.anchor.z = this.z0; L.anchor.yaw = b.rootYaw();
    if (L.remaining < 0.12) {
      const need = b.tx - b.x;
      if (Math.abs(need) > 0.26 && Math.sign(need) === this.stepDir) { this.stage = 'none'; this.startStep(L, b); } else this.endStep(false);
    }
  }
  private endStep(abort: boolean) {
    const L = this.layer, b = this.b, p = L.pelvisWorld;
    b.replant(p.x, b.z, L.footW); L.commitRoot(); L.anchor.x = b.x; L.anchor.z = b.z;
    L.stop(abort ? 0.1 : 0.15); this.stage = 'none'; this.stepCool = L.time + 0.4;
  }
  /** fingers spread wide behind where the ball will arrive, in the last ~0.3 s before a catch; the grip closes them on contact */
  openHands(g: { open(i: number, w: number): void }) {
    const b = this.b, pl = b.plan; if (!pl || b.heldBall || b.phase === 'ready' || b.phase === 'react') return;
    const s = b.t - b.shotT, w = smooth((s - (pl.tC - 0.3)) / 0.12) * (1 - smooth((s - pl.tC - 0.03) / 0.07)); if (w < 0.01) return;
    const near = pl.side > 0 ? 1 : 0;
    for (let i = 0; i < 2; i++) if (!pl.lateral || i === near) g.open(i, w);
  }
  missV = ''; miss = -1;
  private tmp = new THREE.Vector3();
  /** After the final pose, measure the blocking limb and follow the captured pelvis. */
  post() {
    const b = this.b, L = this.layer, pl = b.plan;
    if (this.stage !== 'none') {
      L.rig.bone('foot_r').getWorldPosition(L.footW[0]);
      L.rig.bone('foot_l').getWorldPosition(L.footW[1]);
    }
    if (pl && this.miss < 0 && b.t - b.shotT >= pl.tC) {
      this.miss = Infinity;
      for (const sd of ['r', 'l']) {
        const bone = pl.leg ? `ball_${sd}` : `hand_${sd}`;
        const delta = L.rig.bone(bone).getWorldPosition(this.tmp).sub(pl.P);
        if (delta.length() < this.miss) {
          this.miss = delta.length();
          this.missV = `${bone} ${delta.toArray().map((v) => v.toFixed(2)).join(',')}`;
        }
      }
    }
    if (this.stage === 'step' || this.stage === 'save') b.x = L.pelvisWorld.x;
    if (this.stage === 'save') b.z = L.pelvisWorld.z;
  }

  /** Only play a full-body save when there is time for a push-off. Otherwise
   * keep the planted block. The slide and rolling clips are already on the
   * floor well before their tagged contact frame, and the running catch
   * needs several strides of approach that the keeper doesn't have. */
  private startSave(pl: Plan, dt: number) {
    const b = this.b, L = this.layer, lib = L.lib;
    const lead = pl.tC - (b.t - b.shotT) + dt; // layer.update still advances this frame
    const jump = pl.P.y >= 1.86 && lead >= 0.3;
    if (!jump && !pl.lateral) return;
    let c: Clip | undefined;
    if (jump) c = lib.pick('save_catch_jump', pl.side > 0);
    else if (pl.P.y < 0.66) c = lib.pick('save_block_body', pl.side < 0);
    else c = lib.forSide(pl.P.y < 1.12 ? 'save_dive_low' : 'save_dive_high', pl.side);
    if (!c || c.contactT === undefined) return;

    // Scale pelvis travel only. The hand's offset from the pelvis stays the
    // same length, including in depth when the original capture lunges forward.
    const hand = c.handC[pl.side > 0 ? 0 : 1], dc = c.dContact;
    const dx = pl.P.x - b.x, dz = pl.P.z - b.z;
    const kx = clamp((dx - (hand.x - dc.x)) / dc.x, 0, jump ? 2.7 : 0.85);
    // the hand sticks out `hand.x - dc.x` beyond the pelvis whatever the travel: when P is nearer than that, the arm is pulled back by IK so the hand never ends past P
    this.over = Math.max(0, Math.abs(kx * dc.x + (hand.x - dc.x)) - Math.abs(dx));
    const kz = clamp((dz - (hand.z - dc.z)) / dc.z, 0.08, 1);
    const post = jump ? 0.8 : clamp(kx, 0.32, 0.7);
    this.x0 = L.anchor.x = b.x; this.z0 = L.anchor.z = b.z; L.anchor.yaw = b.rootYaw();
    const approach = Math.min(c.contactT, jump ? 0.43 : 0.55);
    L.play(c.name.replace(/~m$/, ''), {
      mirror: c.name.endsWith('~m'), snap: true, blend: 0.16,
      from: c.contactT - approach, rate: Math.min(1.65, approach / lead), rate2: 1.2,
      rootScale: { x: kx, z: kz, post }, rootGain: 1, fadeOut: 0.3,
    });
    this.saveName = c.name; this.stage = 'save'; L.feetLock = jump;
    pl.clip = true; b.clipBusy = true; b.phase = 'crouch';
  }
  private finish(abort: boolean) {
    const L = this.layer, b = this.b, p = L.pelvisWorld;
    b.standUp(p.x, p.z, L.footW); L.commitRoot(); L.anchor.x = b.x; L.anchor.z = b.z; L.feetLock = true;
    L.reach.forEach((r) => { r.w = 0; });
    if (abort) L.stop(0.2); // otherwise the clip's own fade follows the last recovery frames
    this.stage = 'none'; this.stepCool = L.time + 0.35;
  }
  /** dev: play a reaction clip now (upper body) */
  force(name: string) { const L = this.layer; if (this.stage !== 'none' || !L.lib.has(name)) return false; this.moodClip = true; this.mood = 'idle'; this.holdMood = L.time + 99; L.play(name, { weights: { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 }, blend: 0.25, rootGain: 0, fadeOut: 0.35, snap: true }); return true; }

  reset() { this.b.stepMode = false; this.seen = null; this.prevBall = ''; this.holdMood = 0; this.stepCool = 0; this.miss = -1; this.missV = ''; this.saveName = ''; this.mood = 'idle'; this.moodClip = false; this.idleOn = false; this.stage = 'none'; this.b.clipBusy = false; this.layer.clear(); }
}
