import * as THREE from 'three';
import type { Clip, ClipLayer } from '../character/clips';
import { clamp, smooth } from '../character/math';
import { FX } from './fx';
import { KEEPER_HOME } from '../constants';
import { ground } from './recover';
import { contactHand } from './saves';
import { GOAL_HALF } from '../constants';
import { LEVEL, rampG, type Plan } from './plan';
import type { KeeperBrain } from './brain';

const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

/**
 * Hybrid controller for Anna: the brain still runs the whole save (reaction, dive, colliders decide contact), then for a ground dive the
 * captured landing clip takes over the body (pose-matched), a get-up clip follows, and she is handed back to the brain in the ready stance.
 * The brain waits in 'land' (clipBusy) while the clips play; the layer's foot locking keeps the feet planted on the floor.
 */
export class KeeperClips {
  /** 0 none, 1 a captured save clip, 2 landing clip (fallback chain), 3 get-up, 4 a captured side step */
  private stage: 0 | 1 | 2 | 3 | 4 = 0;
  private yawGet = 0; private riseT = 1; private holdUntil = 0;
  private gu: Clip | null = null;
  rate = 1.35; // get-up speed (the captured ones are slow and careful)
  constructor(readonly layer: ClipLayer, public b: KeeperBrain) {}
  get stageName() { return ['none', 'save', 'land', 'getup', 'step'][this.stage]; }
  saveName = '';

  /** before rig.update(): start / chain / end clips and place the layer's anchor */
  private prevBall = ''; private holdMood = 0; private mood = 'idle'; private moodClip = false; private idleOn = false;
  /** moods: a captured performance for the upper body (legs and pelvis stay procedural, planted); idles: additive weight shifts under the stance */
  private moods(L: ClipLayer, b: KeeperBrain) {
    const lib = L.lib, m = b.moodCur, up = { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 };
    const act = b.phase === 'ready' && m !== 'idle';
    if (m !== this.mood) {
      this.mood = m;
      const names = m === 'sad' ? lib.names('react').filter((n) => /sad|disap|shrug|miss/.test(n) && !n.endsWith('~m')) : m === 'cheer' ? lib.names('celebrate') : [];
      if (act && names.length) { L.play(names[Math.floor(b.rng2() * names.length)], { blend: 0.25, weights: up, rootGain: 0, fadeOut: 0.3, rate: 1.15, snap: true }); this.moodClip = true; this.idleOn = false; }
      else if (this.moodClip) { L.stop(0.3); this.moodClip = false; }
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
  private seen: Plan | null = null; private x0 = 0; private z0 = 0; private saveClip: Clip | null = null;
  pre(dt = 1 / 60) {
    const L = this.layer, b = this.b, pl = b.plan;
    b.stepMode = FX.clips && L.lib.has('step_side_l');
    if (this.stage === 4) { this.stepTick(L, b); return; }
    if (this.stage === 0) {
      L.anchor.x = b.x; L.anchor.z = b.z;
      if (b.phase === 'ready' && b.z !== KEEPER_HOME.z) b.z += clamp(KEEPER_HOME.z - b.z, -0.7 * dt, 0.7 * dt); // step back to the line
      L.anchor.yaw = b.rootYaw(); this.moods(L, b);
      if (FX.clips && pl && pl !== this.seen && b.phase === 'crouch') { this.seen = pl; if (!this.startSave(pl)) { /* no clip: the procedural dive plays */ } }
      if (FX.clips && !L.cur && !this.stage && b.phase === 'land' && pl && ground(pl) && !b.clipBusy) this.startLand();
      if (b.stepMode && !L.cur?.name.startsWith('step') && b.phase === 'ready' && !b.pending && !this.moodClip && b.moodCur === 'idle' && Math.abs(b.tx - b.x) > 0.26 && L.time > this.stepCool) this.startStep(L, b);
      return;
    }
    if (this.stage === 1) { // a save clip: the anchor stays where she started, the brain's root follows the clip (post())
      const s = b.t - b.shotT;
      if (this.follow && pl) { const tC = pl.tC - this.shift + (pl.wrong ? 0.13 : 0), u = smooth((s - (tC - 0.55)) / 0.4); L.anchor.x = b.x + this.ox * u; L.anchor.z = b.z + this.oz * u; } else if (this.follow) { L.anchor.x = b.x; L.anchor.z = b.z; } else { L.anchor.x = this.x0; L.anchor.z = this.z0; }
      L.anchor.yaw = b.rootYaw();
      const c = this.saveClip!;
      if (pl) { // before contact the reaching hands are steered to where the ball really will be (and held there a moment: the ball may arrive a touch early or late)
        const tC = pl.tC - this.shift + (pl.wrong ? 0.13 : 0), w = (FX.reachIK ? 1 : 0) * smooth((s - (tC - 0.4)) / 0.15) * (1 - smooth((s - tC - 0.1) / 0.2));
        const wide = this.follow; // in place: both hands go wide of the intercept, covering the error of her read (as the procedural arms-out block does)
        for (let i = 0; i < 2; i++) {
          const ok = contactHand(pl, i, this.tmp), r = L.reach[i]; r.max = wide ? 1.1 : 0.6;
          if (wide) { r.t.copy(pl.P); r.t.x = this.fixW * (this.xc + (i ? 1 : -1) * 0.6) + (1 - this.fixW) * (pl.P.x + (i ? 1 : -1) * 0.25); r.t.y += (i ? 0.1 : -0.1); r.w = w; } else if (ok) { r.t.copy(this.tmp); r.w = w; } else r.w = 0;
        }
      }
      L.feetLock = L.clipTime > (c.contactT ?? 0) + 1.5;
      if (b.pending) this.finish(true);
      else if (L.remaining < 0.3 + 0.001) this.finish(false);
      return;
    }
    L.anchor.x = b.x; L.anchor.z = b.z;
    if (this.stage === 2) {
      L.anchor.yaw = this.landYaw + b.rootYaw();
      if (L.time >= this.holdUntil && L.remaining <= 0.001) this.startGetup();
    } else {
      const u = smooth(L.clipTime / Math.max(0.1, this.riseT));
      L.anchor.yaw = this.yawGet * (1 - u) + b.rootYaw();
      if (L.remaining < 0.3 + 0.001) this.finish(false);
    }
  }
  private stepDir = 0; private stepCool = 0;
  private startStep(L: ClipLayer, b: KeeperBrain) {
    const need = b.tx - b.x, dir = need > 0 ? 1 : -1, ad = Math.abs(need);
    const big = ad > 0.9 && b.rng2() < 0.5 && L.lib.has('step_side_b_l');
    // step_side_l has foot-twist glitches in its source; the _r clip (mirrored for steps to +x) is clean
    const c = big ? L.lib.forSide('step_side_b', dir as 1 | -1) : dir < 0 ? L.lib.get('step_side_r') : L.lib.pick('step_side_r', true); if (!c) return;
    const kx = clamp(ad / Math.max(0.3, Math.abs(c.dEnd.x)), 0.25, 1.1);
    this.stepDir = dir; this.x0 = b.x; this.z0 = b.z; this.stage = 4;
    L.anchor.x = b.x; L.anchor.z = b.z; L.anchor.yaw = b.rootYaw();
    L.play(c.name.replace(/~m$/, ''), { mirror: c.name.endsWith('~m'), blend: 0.12, snap: true, weights: { pelvis: 1, spine: 0.5, head: 0.2, armL: 0, armR: 0, legL: 1, legR: 1 }, rootScale: { x: kx, z: 0, post: 1 }, rootGain: 1, fadeOut: 0.15 });
    L.feetLock = true; this.idleOn = false;
  }
  private stepTick(L: ClipLayer, b: KeeperBrain) {
    if (b.pending || b.phase !== 'ready' || b.moodCur !== 'idle' || !FX.clips) { this.endStep(true); return; } // a shot (or a mood) cancels the step at once
    L.anchor.x = this.x0; L.anchor.z = this.z0; L.anchor.yaw = b.rootYaw();
    if (L.remaining < 0.12) {
      const need = b.tx - b.x;
      if (Math.abs(need) > 0.26 && Math.sign(need) === this.stepDir) { this.stage = 0; this.startStep(L, b); } else this.endStep(false);
    }
  }
  private endStep(abort: boolean) {
    const L = this.layer, b = this.b, p = L.pelvisWorld;
    b.replant(p.x, b.z, L.footW); L.commitRoot(); L.anchor.x = b.x; L.anchor.z = b.z;
    L.stop(abort ? 0.1 : 0.15); this.stage = 0; this.stepCool = L.time + 0.4;
  }
  private tmp = new THREE.Vector3(); private shift = 0; private follow = false; missV = ''; kxDbg = 0; ox = 0; oz = 0; xc = 0; fixW = 0.5; miss = -1; private missAt = -1; private tmp2 = new THREE.Vector3();
  /** after layer.update(): the brain's root follows the clip's pelvis */
  post() {
    const pl = this.b.plan;
    if (this.stage === 1 && pl) { // dev: how far were the hands from the aim at the contact time?
      const s = this.b.t - this.b.shotT, tC = pl.tC - this.shift + (pl.wrong ? 0.13 : 0);
      if (s >= tC && this.missAt < 0) { this.missAt = s; let m = 9; for (let i = 0; i < 2; i++) if (contactHand(pl, i, this.tmp)) m = Math.min(m, this.layer.rig.bone(i ? 'hand_l' : 'hand_r').getWorldPosition(this.tmp2).distanceTo(this.tmp)); this.miss = m; this.missV = this.tmp2.clone().sub(this.tmp).toArray().map((v) => v.toFixed(2)).join(',') + ` kx=${this.kxDbg.toFixed(2)} P=${pl.P.toArray().map((v) => v.toFixed(2))} x0=${this.x0.toFixed(2)}`; }
    }
    if (this.stage === 4) { this.b.x = this.layer.pelvisWorld.x; return; }
    if (this.stage !== 1 || this.follow) return;
    const p = this.layer.pelvisWorld; this.b.x = p.x; this.b.z = p.z;
  }

  /** where the clip's reaching hand is at the contact frame (measured on the bones): the hand furthest out sideways for a dive, both hands' middle otherwise */
  private reachOf(c: Clip): [number, number, number] {
    const a = c.handC[0], b = c.handC[1];
    if (Math.abs(c.dContact.x) > 0.5 || Math.max(Math.abs(a.x), Math.abs(b.x)) > 0.9) { const h = Math.abs(a.x) > Math.abs(b.x) ? a : b; return [h.x, h.y, h.z]; }
    return [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2];
  }
  /** the save clip that best matches where the ball will be: side, lateral distance, height */
  private startSave(pl: Plan): boolean {
    const L = this.layer, b = this.b, lib = L.lib;
    if (pl.type === 'flinch') return false;
    const xEnd = b.x + pl.vx * rampG(Math.max(0.05, pl.tC - pl.tPush)), ex = pl.lateral ? pl.P.x - b.x : pl.P.x - xEnd, ey = pl.P.y; // in place the brain still shuffles her to xEnd; the clip's hands cover the rest
    let best: { c: Clip; name: string; mirror: boolean } | null = null, bc = 1e9;
    for (const c of lib.clips.values()) {
      if (c.info.category !== 'save' || !c.info.reach || c.info.contact === undefined || c.name.endsWith('~m')) continue;
      for (const mirror of c.info.side === 'c' ? [false, true] : [false]) {
        const m = mirror ? lib.pick(c.name, true)! : c; const r = this.reachOf(m);
        if (m.info.side !== 'c' && (m.info.side === 'l') !== pl.side > 0) continue;
        const lat = Math.abs(r[0]) > 0.7; // a real dive
        // the hand is `ext` beyond the pelvis and the pelvis travel can be scaled 0..1.25: so the hand reaches ext .. ext + 1.25 travel
        const ax = Math.abs(ex), rx = Math.abs(r[0]), ext = Math.max(0, rx - Math.abs(m.dContact.x)), hi = ext + Math.abs(m.dContact.x);
        const sg = Math.sign(r[0]) === Math.sign(ex) || Math.abs(r[0]) < 0.3 ? 0 : 4;
        const lx = lat ? (ax < ext ? ((ext - ax) / 0.3) ** 2 * 3 : ax > hi ? ((ax - hi) / 0.5) ** 2 : 0) : ((ex - r[0]) / 0.5) ** 2;
        if (lat !== pl.lateral) continue;
        const cost = lx + sg + ((ey - r[1]) / 0.5) ** 2;
        if (cost < bc) { bc = cost; best = { c: m, name: c.name, mirror }; }
      }
    }
    if (!best) return false;
    const c = best.c, r = this.reachOf(c), lat = Math.abs(r[0]) > 0.7;
    this.ox = 0; this.oz = 0; this.xc = xEnd; this.fixW = clamp(LEVEL[b.level].err / 0.75, 0, 1) * 0.9; // the worse her read, the more the hands stay wide of the body instead of trusting the aim
    if (!lat) { this.ox = clamp(pl.P.x - xEnd - r[0], -0.4, 0.4); this.oz = clamp(pl.P.z - b.z - r[2], -0.35, 0.45); } // in place: slide / step the whole clip so its hands pass through the ball's path
    this.miss = -1; this.missAt = -1; pl.clip = lat; this.follow = !lat; this.saveClip = c; this.saveName = c.name;
    this.x0 = b.x; this.z0 = b.z;
    const dc = Math.abs(c.dContact.x), kx = lat ? clamp((Math.abs(ex) - Math.max(0, Math.abs(r[0]) - dc)) / Math.max(0.1, dc), 0, 1) : 1;
    // the part after the contact (landing roll, get-up) travels less if she would otherwise end far outside the posts
    const room = Math.max(0.1, GOAL_HALF + 0.25 - Math.abs(b.x + Math.sign(r[0] || 1) * kx * c.dContact.x * 0)), tail = Math.max(0.05, Math.abs(c.dEnd.x - c.dContact.x));
    const reachEnd = Math.abs(b.x + Math.sign(r[0] || 1) * (kx * Math.abs(c.dContact.x))), post = clamp((GOAL_HALF + 0.3 - reachEnd) / tail, 0.15, 1);
    void room;
    const kz = lat ? clamp(0.5 / Math.max(0.3, r[2]), 0.15, 1) : 1, dz = Math.max(0, r[2] * kz - 0.45); // a clip that lunges forward meets the ball earlier (it travels ~11 m/s towards her)
    this.shift = dz / 11; this.kxDbg = kx;
    const s = b.t - b.shotT, lead = pl.tC - this.shift + (pl.wrong ? 0.13 : 0) - s;
    L.anchor.x = b.x; L.anchor.z = b.z; L.anchor.yaw = b.rootYaw();
    L.play(best.name, { mirror: best.mirror, snap: true, blend: 0.12, contactAt: L.time + Math.max(0.05, lead), rateMin: 0.7, rateMax: 1.6, rate2: 1.2, rootScale: { x: kx, z: kz, post }, rootGain: 1, fadeOut: 0.3 });
    L.feetLock = false; b.clipBusy = true; this.stage = 1;
    return true;
  }
  private landYaw = 0;
  private startLand() {
    const L = this.layer, b = this.b, pl = b.plan!, lib = L.lib;
    const c = lib.forSide('land_dive', pl.side) ?? lib.forSide('land_face', pl.side); if (!c) return;
    const D = pl.side * Math.PI / 2; // the dive direction (+x = her left)
    this.landYaw = Math.abs(c.dEnd.x) > Math.abs(c.dEnd.z) ? 0 : D - c.yawEnd; // the *_l/_r landings already dive sideways
    L.anchor.yaw = this.landYaw + b.rootYaw();
    // the get-up that starts the way she lies, heading closest (mirrored variants included)
    let best = 1e9; this.gu = null; const Dend = c.yawEnd + this.landYaw;
    for (const n of lib.names('getup')) {
      if (n.endsWith('~m') || n === 'getup_stand') continue;
      for (const m of [false, true]) {
        const g = lib.pick(n, m); if (!g || g.lieStart !== c.lieEnd) continue;
        const d = Math.abs(wrap(Dend - g.yawStart)); if (d < best) { best = d; this.gu = g; this.yawGet = wrap(Dend - g.yawStart); this.guMirror = m; this.guBase = n; }
      }
    }
    if (!this.gu) return;
    b.clipBusy = true; this.stage = 2;
    const tc = c.contactT ?? 0.6;
    L.play(c.name.replace(/~m$/, ''), { mirror: c.name.endsWith('~m'), snap: true, blend: 0.2, hold: true, contactAt: L.time + 0.18, from: Math.max(0, tc - 0.5), rootGain: 0.3 }); L.feetLock = false; // she slides along the floor on her momentum
    this.holdUntil = L.time + 0.25;
  }
  private guMirror = false; private guBase = '';
  private startGetup() {
    const L = this.layer;
    this.stage = 3; L.anchor.yaw = this.yawGet + this.b.rootYaw(); // before play(): the pose-match offset is measured at this heading
    L.play(this.guBase, { mirror: this.guMirror, snap: true, blend: 0.15, rate: this.rate, fadeOut: 0.3, rootGain: 1 }); L.feetLock = true;
    this.riseT = this.gu!.riseT || this.gu!.dur * 0.6;
  }
  private finish(abort: boolean) {
    const L = this.layer, b = this.b, p = L.pelvisWorld;
    b.standUp(p.x, p.z, L.footW); L.commitRoot(); L.anchor.x = b.x; L.anchor.z = b.z; L.feetLock = true;
    L.reach.forEach((r) => { r.w = 0; });
    if (abort) { L.stop(0.2); if (b.pending) b.phase = 'react'; }
    this.stage = 0; this.gu = null; this.saveClip = null;
    if (!abort && b.lastResult === 'save' && b.plan && FX.clips) this.afterSave(b.plan);
  }
  /** dev: play a reaction clip now (upper body) */
  force(name: string) { const L = this.layer; if (this.stage !== 0 || !L.lib.has(name)) return false; this.moodClip = true; this.mood = 'idle'; this.holdMood = L.time + 99; L.play(name, { weights: { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 }, blend: 0.25, rootGain: 0, fadeOut: 0.35, snap: true }); return true; }
  /** a good save is celebrated, sometimes she points / shouts instructions to her defence */
  private afterSave(pl: Plan) {
    const L = this.layer, b = this.b, big = pl.lateral || pl.type === 'star' || pl.type === 'high' || Math.abs(pl.P.x) > 1.0, r = b.rng2();
    const names = big && r < 0.6 ? ['celebrate_victory'] : r < 0.8 ? ['react_directing'] : [];
    const n = names.find((k) => L.lib.has(k)); if (!n) return;
    this.moodClip = true; this.mood = 'idle'; this.holdMood = L.time + (L.lib.get(n)?.dur ?? 3) / (n === 'celebrate_victory' ? 1.3 : 1.1) - 0.3;
    L.play(n, { weights: { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 }, blend: 0.25, rootGain: 0, fadeOut: 0.35, snap: true, rate: n === 'celebrate_victory' ? 1.3 : 1.1 });
  }

  reset() { this.b.stepMode = false; this.seen = null; this.saveClip = null; this.layer.reach.forEach((r) => { r.w = 0; }); this.mood = 'idle'; this.moodClip = false; this.idleOn = false; this.stage = 0; this.b.clipBusy = false; this.layer.clear(); }
}
void (null as unknown as THREE.Vector3);
