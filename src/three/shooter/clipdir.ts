import type { ClipLayer } from '../character/clips';
import * as THREE from 'three';
import { FX } from '../keeper/fx';
import { clamp, smooth } from '../character/math';
import type { ShooterBrain } from './brain';

const UP = { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 };
const IDLE = { pelvis: 0, spine: 0.5, head: 0, armL: 0, armR: 0, legL: 0, legR: 0 }; // arms stay IK-driven: they hold the ball

/** Maja: a mocap idle (additive weight shifts) while she waits with the ball, a captured celebration / disappointment after the result. */
export class ShooterClips {
  private on: 'none' | 'idle' | 'react' = 'none';
  private lastResult: unknown = null;
  constructor(readonly layer: ClipLayer) {}
  // ---- the throw: the drag scrubs the clip's wind-up, the release runs it through
  private tw: 'none' | 'wind' | 'throw' = 'none'; private off = new THREE.Vector3(); private calibrated = false;
  private static T0 = 1.3; private static T1 = 1.55; // clip seconds: ball held in front of the chest -> cocked, just before the release at ~1.63
  /** after rig.update while no clip owns the arm: remember where the ball sits relative to the hand bone */
  calibrate(procPoint: THREE.Vector3) { if (this.tw !== 'none' || this.layer.wc.armR > 0.02) return; this.layer.rig.bone('hand_r').updateWorldMatrix(true, false); this.off.copy(procPoint); this.layer.rig.bone('hand_r').worldToLocal(this.off); this.calibrated = true; }
  /** the ball follows the real hand bone while the clip drives the throwing arm */
  attach(out: THREE.Vector3): boolean {
    if (!this.calibrated || this.layer.wc.armR < 0.05 || this.tw === 'none') return false;
    const h = this.layer.rig.bone('hand_r'); h.updateWorldMatrix(true, false); out.copy(this.off); h.localToWorld(out); return true;
  }
  private throwTick(b: ShooterBrain) {
    const L = this.layer, lib = L.lib, name = 'throw_overhand', pull = b.pullS;
    if (!FX.clips || !FX.throwClip || !lib.has(name)) { if (this.tw !== 'none') { L.stop(0.15); this.tw = 'none'; } return false; }
    const W = (k: number) => ({ pelvis: 0, spine: 0.85 * k, head: 0, armL: 0.9 * k, armR: k, legL: 0, legR: 0 });
    if (this.tw === 'none' && b.mode === 'drag' && pull > 0.04 && (!L.cur || L.cur.name.startsWith('idle') || L.wc.spine < 0.05)) {
      L.play(name, { from: ShooterClips.T0, rate: 0, hold: true, blend: 0.15, weights: W(0), rootGain: 0 }); this.tw = 'wind';
    }
    if (this.tw === 'wind') {
      if (b.mode === 'throw') { // released: run through the release (hand peak speed) and the follow-through
        L.setWeights(W(1)); L.resume(1, { rate2: 1.35, fadeOut: 0.35 }); this.tw = 'throw';
      } else if (b.mode !== 'drag' && b.mode !== 'ready') { L.stop(0.15); this.tw = 'none'; }
      else if (pull < 0.02 && b.mode === 'ready') { L.stop(0.15); this.tw = 'none'; }
      // while she winds up the clip only twists her trunk: its arm holds the ball out in front of the chest, the
      // procedural arm cocks it back behind the head; the clip takes the arm at the release
      else { const k = smooth(clamp(pull * 2, 0, 1)); L.seek(ShooterClips.T1 - 0.08 + 0.08 * smooth(pull)); L.setWeights({ pelvis: 0, spine: 0.5 * k, head: 0, armL: 0, armR: 0, legL: 0, legR: 0 }); }
    } else if (this.tw === 'throw' && !L.cur) this.tw = 'none';
    return this.tw === 'wind' || (this.tw === 'throw' && b.mode === 'throw');
  }
  pre(b: ShooterBrain) {
    if (this.throwTick(b)) return;
    const L = this.layer, lib = L.lib; if (!FX.clips) { if (this.on !== 'none') { L.stop(0.2); this.on = 'none'; } return; }
    const waiting = b.mode === 'ready' || b.mode === 'catch';
    if (b.mode === 'react' && b.result && this.on !== 'react') {
      const goal = b.result === 'goal', pool = goal ? lib.names('celebrate') : lib.names('react').filter((n) => /sad|disap|shrug|miss/.test(n) && !n.endsWith('~m'));
      if (pool.length) { L.play(pool[Math.floor(b.rng2() * pool.length)], { weights: UP, rootGain: 0, blend: 0.25, fadeOut: 0.3, snap: true, rate: 1.1 }); this.on = 'react'; return; }
    }
    if (this.on === 'react' && b.mode !== 'react') { L.stop(0.25); this.on = 'none'; }
    if (waiting && this.on === 'none' && !L.cur && lib.names('idle').length) { L.play(lib.has('idle_keeper') ? 'idle_keeper' : lib.names('idle')[0], { additive: true, loop: true, pingpong: true, weights: IDLE, blend: 0 }); this.on = 'idle'; }
    else if (!waiting && this.on === 'idle') { L.stop(0.2); this.on = 'none'; }
  }
  reset() { this.layer.clear(); this.on = 'none'; }
}
