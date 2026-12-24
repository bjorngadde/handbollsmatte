import * as THREE from 'three';
import { clamp } from '../keeper/math';

/** Face parameters (all springed by the animation system). */
export interface FaceParams {
  lidL: number; lidR: number; // upper lid openness 0 closed .. 1 wide
  squint: number; // lower lid raise 0..1
  browL: number; browR: number; // -1 low .. 1 high
  tiltL: number; tiltR: number; // -1 angry (inner down) .. 1 worried (inner up)
  open: number; smile: number; round: number; tongue: number; // mouth
  blush: number;
  sneer: number; // nose wrinkle (roar, disgust)
}
export const FACE_KEYS: (keyof FaceParams)[] = ['lidL', 'lidR', 'squint', 'browL', 'browR', 'tiltL', 'tiltR', 'open', 'smile', 'round', 'tongue', 'blush', 'sneer'];

/** Named morph channels of the MPFB face -> influences on every skinned mesh that has them. */
export class FaceMorphs {
  private meshes: THREE.SkinnedMesh[] = [];
  constructor(root: THREE.Object3D) { root.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && m.morphTargetDictionary) this.meshes.push(m); }); }

  set(f: FaceParams) {
    const open = (u: number) => clamp(u / 0.9, 0, 1.1);
    const brows = (f.browL + f.browR) / 2, tilt = (f.tiltL + f.tiltR) / 2, wide = Math.max(0, (f.lidL + f.lidR) / 2 - 0.95);
    const set: Record<string, number> = {
      eyeBlinkL: clamp(1 - open(f.lidR), 0, 1), eyeBlinkR: clamp(1 - open(f.lidL), 0, 1), eyeSquint: clamp(f.squint + Math.max(0, f.smile) * 0.25 * f.open, 0, 1), eyeWide: clamp(wide * 4, 0, 1),
      browUp: clamp(Math.max(0, brows), 0, 1), browDown: clamp(Math.max(0, -brows) + Math.max(0, -tilt) * 0.5, 0, 1), browInnerUp: clamp(Math.max(0, tilt), 0, 1),
      mouthSmile: clamp(Math.max(0, f.smile), 0, 1), mouthFrown: clamp(Math.max(0, -f.smile), 0, 1), mouthOpen: clamp(f.open, 0, 1), mouthPucker: clamp(f.round, 0, 1),
      mouthStretch: clamp(f.open * Math.max(0, f.smile) * 0.6, 0, 1), noseSneer: clamp(Math.max(0, -tilt) * 0.3 + f.sneer, 0, 1), tongueOut: clamp(f.tongue, 0, 1),
    };
    set.mouthOpen = clamp(f.open + f.round * 0.4 + f.tongue * 0.5, 0, 1);
    for (const m of this.meshes) {
      const d = m.morphTargetDictionary!, inf = m.morphTargetInfluences!;
      for (const k in d) { const v = set[k]; if (v !== undefined) inf[d[k]] = v; }
    }
  }
}
