import type { ClipLayer } from '../character/clips';
import { FX } from '../keeper/fx';
import type { ShooterBrain } from './brain';

const UP = { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 };
const IDLE = { pelvis: 0, spine: 0.5, head: 0, armL: 0, armR: 0, legL: 0, legR: 0 }; // arms stay IK-driven: they hold the ball

/** Maja: a mocap idle (additive weight shifts) while she waits with the ball, a captured celebration / disappointment after the result. */
export class ShooterClips {
  private on: 'none' | 'idle' | 'react' = 'none';
  private lastResult: unknown = null;
  constructor(readonly layer: ClipLayer) {}
  pre(b: ShooterBrain) {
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
