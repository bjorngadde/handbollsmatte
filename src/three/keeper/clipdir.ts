import * as THREE from 'three';
import type { Clip, ClipLayer } from '../character/clips';
import { clamp, smooth } from '../character/math';
import { FX } from './fx';
import { KEEPER_HOME } from '../constants';
import { ground } from './recover';
import type { KeeperBrain } from './brain';

const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

/**
 * Hybrid controller for Anna: the brain still runs the whole save (reaction, dive, colliders decide contact), then for a ground dive the
 * captured landing clip takes over the body (pose-matched), a get-up clip follows, and she is handed back to the brain in the ready stance.
 * The brain waits in 'land' (clipBusy) while the clips play; the layer's foot locking keeps the feet planted on the floor.
 */
export class KeeperClips {
  private stage: 0 | 1 | 2 = 0;
  private yawGet = 0; private riseT = 1; private holdUntil = 0;
  private gu: Clip | null = null;
  rate = 1.35; // get-up speed (the captured ones are slow and careful)
  constructor(readonly layer: ClipLayer, public b: KeeperBrain) {}
  get stageName() { return ['none', 'land', 'getup'][this.stage]; }

  /** before rig.update(): start / chain / end clips and place the layer's anchor */
  private mood = 'idle'; private moodClip = false; private idleOn = false;
  /** moods: a captured performance for the upper body (legs and pelvis stay procedural, planted); idles: additive weight shifts under the stance */
  private moods(L: ClipLayer, b: KeeperBrain) {
    const lib = L.lib, m = b.moodCur, up = { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 };
    const act = b.phase === 'ready' && m !== 'idle';
    if (m !== this.mood) {
      this.mood = m;
      const names = m === 'sad' ? lib.names('react').filter((n) => /sad|disap|shrug/.test(n) && !n.endsWith('~m')) : m === 'cheer' ? lib.names('celebrate') : [];
      if (act && names.length) { L.play(names[Math.floor(b.rng2() * names.length)], { blend: 0.25, weights: up, rootGain: 0, fadeOut: 0.3, rate: 1.15, snap: true }); this.moodClip = true; this.idleOn = false; }
      else if (this.moodClip) { L.stop(0.3); this.moodClip = false; }
    }
    if (this.moodClip && !act) { L.stop(0.3); this.moodClip = false; }
    if (!this.moodClip && !L.cur && FX.clips && b.phase === 'ready' && m === 'idle' && lib.names('idle').length) {
      L.play(lib.names('idle')[0], { additive: true, loop: true, pingpong: true, weights: { pelvis: 0, spine: 0.6, head: 0.35, armL: 0.25, armR: 0.25, legL: 0, legR: 0 }, snap: false, blend: 0 }); this.idleOn = true;
    }
    if (this.idleOn && (b.phase !== 'ready' || m !== 'idle' || b.tenseW > 0.5)) { L.stop(0.25); this.idleOn = false; }
  }
  pre(dt = 1 / 60) {
    const L = this.layer, b = this.b, pl = b.plan;
    L.anchor.x = b.x; L.anchor.z = b.z;
    if (this.stage === 0 && b.phase === 'ready' && b.z !== KEEPER_HOME.z) b.z += clamp(KEEPER_HOME.z - b.z, -0.7 * dt, 0.7 * dt); // step back to the line
    if (this.stage === 0) { L.anchor.yaw = b.rootYaw(); this.moods(L, b); if (FX.clips && b.phase === 'land' && pl && ground(pl) && !L.cur) this.startLand(); return; }
    if (this.stage === 1) {
      L.anchor.yaw = this.landYaw + b.rootYaw();
      if (L.time >= this.holdUntil && L.remaining <= 0.001) this.startGetup();
    } else {
      const c = this.gu!, u = smooth(L.clipTime / Math.max(0.1, this.riseT));
      L.anchor.yaw = this.yawGet * (1 - u) + b.rootYaw();
      if (L.remaining < 0.3 + 0.001) this.finish();
    }
  }
  private landYaw = 0;
  private startLand() {
    const L = this.layer, b = this.b, pl = b.plan!, lib = L.lib;
    const c = lib.forSide('land_dive', pl.side) ?? lib.get('land_dive'); if (!c) return;
    const D = pl.side * Math.PI / 2; // the dive direction (+x = her left)
    this.landYaw = D - c.yawEnd;
    L.anchor.yaw = this.landYaw + b.rootYaw();
    // get-up with the heading closest to where she lies (mirrored variants included)
    let best = 1e9; this.gu = null;
    // prone landings get up from prone: a small bonus for the face-down get-up
    for (const base of ['getup_face', 'getup_side']) for (const m of [false, true]) {
      const g = lib.pick(base, m); if (!g) continue;
      const d = Math.abs(wrap(D - g.yawStart)) - (base === 'getup_face' ? 0.8 : 0); if (d < best) { best = d; this.gu = g; this.yawGet = wrap(D - g.yawStart); this.guMirror = m; this.guBase = base; }
    }
    b.clipBusy = true; this.stage = 1;
    const tc = c.contactT ?? 0.6;
    L.play(c.name.replace(/~m$/, ''), { mirror: c.name.endsWith('~m'), snap: true, blend: 0.2, hold: true, contactAt: L.time + 0.18, from: Math.max(0, tc - 0.5), rootGain: 0.3 }); L.feetLock = false; // she slides along the floor on her momentum
    this.holdUntil = L.time + 0.25;
    this.landClipLen = c.dur;
  }
  private guMirror = false; private guBase = ''; private landClipLen = 0;
  private startGetup() {
    const L = this.layer;
    this.stage = 2; L.anchor.yaw = this.yawGet + this.b.rootYaw(); // before play(): the pose-match offset is measured at this heading
    L.play(this.guBase, { mirror: this.guMirror, snap: true, blend: 0.15, rate: this.rate, fadeOut: 0.3, rootGain: 1 }); L.feetLock = true;
    this.riseT = this.gu!.riseT || this.gu!.dur * 0.6;
  }
  private finish() {
    const L = this.layer, b = this.b, p = L.pelvisWorld;
    b.standUp(p.x, p.z, L.footW); L.commitRoot(); L.anchor.x = b.x; L.anchor.z = b.z; L.feetLock = true;
    this.stage = 0; this.gu = null;
  }
  reset() { this.mood = 'idle'; this.moodClip = false; this.idleOn = false; this.stage = 0; this.b.clipBusy = false; this.layer.clear(); }
}
void (null as unknown as THREE.Vector3);
