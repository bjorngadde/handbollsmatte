import type { ClipLayer } from '../character/clips';
import { FX } from './fx';
import type { Mood } from '../types';
import type { KeeperBrain } from './brain';

/** Captured clips, only where nothing has to hit a target: celebrations, sulking and the idle weight shifts. */
export class KeeperClips {
  constructor(readonly layer: ClipLayer, public b: KeeperBrain) {}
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
  /** before rig.update(): start / stop clips and place the layer's anchor */
  pre() {
    const L = this.layer, b = this.b;
    L.anchor.x = b.x; L.anchor.z = b.z; L.anchor.yaw = b.rootYaw();
    this.moods(L, b);
    b.capturedMood = this.moodClip ? this.mood : 'idle';
  }
  /** dev: play a reaction clip now (upper body) */
  force(name: string) { const L = this.layer; if (this.b.phase === 'save' || !L.lib.has(name)) return false; this.moodClip = true; this.mood = 'idle'; this.holdMood = L.time + 99; L.play(name, { weights: { pelvis: 0, spine: 0.85, head: 0.7, armL: 0.9, armR: 0.9, legL: 0, legR: 0 }, blend: 0.25, rootGain: 0, fadeOut: 0.35, snap: true }); return true; }

  reset() { this.prevBall = ''; this.holdMood = 0; this.mood = 'idle'; this.moodClip = false; this.idleOn = false; this.layer.clear(); }
}
