import * as THREE from 'three';
import type { CharacterRig } from '../character/rig';
import type { KeeperBrain } from '../keeper/brain';

export interface MetricRun { jit: [string, number][]; jitAll: number; maxW: number; maxBone: string; top: [string, number][]; pops: number; log: string[]; floorSlide: number; sunk: number; slide: number; plantedFrames: number; footV: number; minFootY: number; frames: number }

const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
/** Dev-only: samples a rig every frame (call after the keeper updated) -> max angular velocity per bone (rad/s) and foot slide while planted (m). */
export function motionMetrics(rig: CharacterRig, brain: () => KeeperBrain, popW = 50, locked?: (i: number) => boolean, clipOn?: () => boolean) {
  const names = [...rig.bones.keys()].filter((n) => !/^(index|middle|ring|pinky|thumb)_|^spring_/.test(n));
  const prev = new Map<string, THREE.Quaternion>(), maxW = new Map<string, number>();
  const feet = ['foot_r', 'foot_l'].map((n) => ({ b: rig.bone(n), p: new THREE.Vector3(), has: false, was: false }));
  const jq = new Map<string, { q: THREE.Quaternion; v: THREE.Vector3 | null; v2: THREE.Vector3 | null; sum: number; n: number; d: number[] }>(), jv = new THREE.Vector3(), jr = new THREE.Quaternion();
  const v = new THREE.Vector3(), r: MetricRun = { jit: [], jitAll: 0, maxW: 0, maxBone: '', top: [], pops: 0, log: [], floorSlide: 0, sunk: 0, slide: 0, plantedFrames: 0, footV: 0, minFootY: 9, frames: 0 };
  return {
    reset() { jq.clear(); prev.clear(); maxW.clear(); feet.forEach((f) => { f.has = false; f.was = false; }); Object.assign(r, { maxW: 0, maxBone: '', top: [], pops: 0, log: [], floorSlide: 0, sunk: 0, slide: 0, plantedFrames: 0, footV: 0, minFootY: 9, frames: 0 }); },
    sample(dt: number, measure: boolean) {
      const b = brain(); let pop = false;
      // jitter: the second difference of the local rotation vector (rad per frame^2): ~0 for smooth motion, large for high-frequency trembling
      if (measure) for (const n of names) {
        const q = rig.bone(n).quaternion; let J = jq.get(n); if (!J) { jq.set(n, { q: q.clone(), v: null, v2: null, sum: 0, n: 0, d: [] }); continue; }
        jr.copy(J.q).invert().multiply(q); if (jr.w < 0) jr.set(-jr.x, -jr.y, -jr.z, -jr.w);
        const ang = 2 * Math.acos(Math.min(1, jr.w)), s = Math.sqrt(Math.max(1e-12, 1 - jr.w * jr.w)); jv.set(jr.x / s, jr.y / s, jr.z / s).multiplyScalar(ang / (dt * 60));
        // tremor = the second difference of the angular velocity (third difference of the angle): ~0 for any smooth motion, large for a high-frequency shake
        if (J.v && J.v2) { const dd = Math.hypot(jv.x - 2 * J.v.x + J.v2.x, jv.y - 2 * J.v.y + J.v2.y, jv.z - 2 * J.v.z + J.v2.z); J.sum += dd; J.d.push(dd); J.n++; J.v2.copy(J.v); J.v.copy(jv); } else if (J.v) { J.v2 = J.v.clone(); J.v.copy(jv); } else J.v = jv.clone();
        J.q.copy(q);
      } else for (const n of names) { const J = jq.get(n); if (J) J.q.copy(rig.bone(n).quaternion); else jq.set(n, { q: rig.bone(n).quaternion.clone(), v: null, v2: null, sum: 0, n: 0, d: [] }); }
      for (const n of names) {
        const q = rig.bone(n).quaternion, p = prev.get(n);
        if (p) { const w = (2 * Math.acos(Math.min(1, Math.abs(p.dot(q))))) / dt; if (measure && w > (maxW.get(n) ?? 0)) maxW.set(n, w); if (measure && w > popW) { pop = true; if (r.log.length < 14) r.log.push(`${r.frames}:${n}:${w.toFixed(0)}`); } p.copy(q); } else prev.set(n, q.clone());
      }
      const sk = b.sk; ([['P:shR', sk.sh[0]], ['P:shL', sk.sh[1]], ['P:elL', sk.el[1]], ['P:pel', sk.pelvis]] as [string, THREE.Object3D][]).forEach(([n, j]) => {
        const p = prev.get(n); if (p) { const w = (2 * Math.acos(Math.min(1, Math.abs(p.dot(j.quaternion))))) / dt; if (measure && w > popW && r.log.length < 24) r.log.push(`${r.frames}:${n}:${w.toFixed(0)}`); p.copy(j.quaternion); } else prev.set(n, j.quaternion.clone());
      });
      if (measure) { r.frames++; if (pop) r.pops++; }
      feet.forEach((f, i) => {
        f.b.getWorldPosition(v);
        const blocking = b.phase === 'block' && b.plan?.leg && i === (b.plan.side > 0 ? 1 : 0);
        const pp = !blocking && b.plantW.x > 0.9 && b.feet[i].swing < 0 && b.feet[i].hold <= 0 && b.feet[i].lift < 0.002 && !b.ex.kick[i] && !b.ex.kickLift[i] && b.phase !== 'air' && b.phase !== 'land';
        const planted = clipOn?.() ? !!locked?.(i) : pp || !!locked?.(i);
        if (measure) {
          r.minFootY = Math.min(r.minFootY, v.y); if (v.y < 0.03) r.sunk++;
          if (f.has && f.p.y < 0.105 && v.y < 0.105) r.floorSlide += Math.hypot(v.x - f.p.x, v.z - f.p.z);
          if (f.has && f.was && planted) { const d = Math.hypot(v.x - f.p.x, v.z - f.p.z); r.slide += d; r.footV = Math.max(r.footV, d / dt); r.plantedFrames++; }
        }
        f.p.copy(v); f.has = true; f.was = planted;
      });
    },
    result(): MetricRun {
      const top = [...maxW.entries()].sort((a, c) => c[1] - a[1]);
      const jl = [...jq.entries()].filter(([n, J]) => J.n > 0 && !/^(ball|clavicle)_/.test(n)).map(([n, J]) => [n, +(med(J.d) * 1000).toFixed(2)] as [string, number]).sort((a, c) => c[1] - a[1]);
      return { ...r, jit: jl.slice(0, 5), jitAll: +(jl.reduce((s, x) => s + x[1], 0) / Math.max(1, jl.length)).toFixed(2), maxW: top[0]?.[1] ?? 0, maxBone: top[0]?.[0] ?? '', top: top.slice(0, 5).map(([n, w]) => [n, +w.toFixed(1)] as [string, number]), slide: +r.slide.toFixed(3), floorSlide: +r.floorSlide.toFixed(3), footV: +r.footV.toFixed(2), minFootY: +r.minFootY.toFixed(3) };
    },
  };
}
