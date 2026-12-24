import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { FxU } from './ArenaEffects';

/**
 * Moving spot beams from the roof rigs: additive soft-edged cones, all merged into ONE draw. The cone orientation is computed in the
 * vertex shader from a target point that follows the mood: slow idle sweep over the stands, a fast team-colour fan on a goal, a cool blue sweep on a save.
 */
const APEX: [number, number, number][] = [[-7.5, 12.3, 2], [7.5, 12.3, 2], [-7.5, 12.3, 10], [7.5, 12.3, 10]];
const LEN = 24, RAD = 2.4;

export function Beams({ u, count }: { u: FxU; count: number }) {
  const { geo, mat } = useMemo(() => {
    const P: number[] = [], N: number[] = [], T: number[] = [], K: number[] = [], A: number[] = [], I: number[] = [];
    for (let k = 0; k < Math.min(count, APEX.length); k++) {
      const c = new THREE.CylinderGeometry(0.05, RAD, LEN, 24, 1, true), p = c.attributes.position, n = c.attributes.normal, base = P.length / 3;
      for (let i = 0; i < p.count; i++) {
        const t = 1 - (p.getY(i) / LEN + 0.5); // 0 at the apex, 1 at the far end
        P.push(p.getX(i), p.getZ(i), t * LEN); N.push(n.getX(i), n.getZ(i), -n.getY(i)); T.push(t); K.push(k); A.push(...APEX[k]);
      }
      for (const j of c.index!.array) I.push(j + base);
      c.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('aT', new THREE.Float32BufferAttribute(T, 1)); g.setAttribute('aK', new THREE.Float32BufferAttribute(K, 1)); g.setAttribute('aApex', new THREE.Float32BufferAttribute(A, 3));
    g.setIndex(I);
    const m = new THREE.ShaderMaterial({
      uniforms: { uTime: u.uTime, uBeam: u.uBeam, uDim: u.uDim, uTension: u.uTension } as unknown as Record<string, THREE.IUniform>,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      vertexShader: `attribute float aT, aK; attribute vec3 aApex;
        uniform float uTime, uDim; uniform vec4 uBeam;
        varying float vT; varying vec3 vN, vV, vCol; varying float vI;
        float env(float t, float d) { return t > 0.0 && t < d ? smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(d - 1.4, d, t)) : 0.0; }
        void main(){
          float k = aK, t = uTime, ph = k * 1.9;
          float wg = env(t - uBeam.x, uBeam.y), ws = env(t - uBeam.z, uBeam.w);
          float side = mod(k, 2.0) < 0.5 ? -1.0 : 1.0;
          // idle: lazy sweep along the back stand (even beams) or the side stands (odd)
          vec3 idle = mod(floor(k / 2.0), 2.0) < 0.5
            ? vec3(sin(t * 0.17 + ph) * 13.0, 2.5 + 1.5 * sin(t * 0.23 + ph * 2.0), -7.0 - 2.0 * cos(t * 0.11 + ph))
            : vec3(side * 13.0, 3.0 + sin(t * 0.2 + ph), 4.0 + 16.0 * (0.5 + 0.5 * sin(t * 0.15 + ph)));
          vec3 fan = vec3(sin(t * 5.5 + k * 1.57) * 11.0, 1.5 + 3.0 * abs(sin(t * 3.1 + k)), -8.0 + 3.0 * sin(t * 2.3 + k));
          vec3 sweep = vec3(sin(t * 1.3 + k * 2.0) * 11.0, 2.5 + sin(t * 0.9 + k), -8.0);
          vec3 target = mix(mix(idle, fan, wg), sweep, ws);
          vec3 d = target - aApex; float dl = length(d); d = dl > 1e-3 ? d / dl : vec3(0.0, -1.0, 0.0);
          vec3 r = cross(d, vec3(0.0, 1.0, 0.0)); float rl = length(r); r = rl > 1e-3 ? r / rl : vec3(1.0, 0.0, 0.0);
          vec3 up = cross(r, d);
          vec3 wp = aApex + r * position.x + up * position.y + d * position.z;
          vN = normalize(r * normal.x + up * normal.y + d * normal.z + vec3(0.0, 1e-5, 0.0));
          vec4 mv = viewMatrix * vec4(wp, 1.0); vV = -mv.xyz; vT = aT;
          vec3 idleC = vec3(0.72, 0.84, 1.0);
          vec3 goalC = mod(k, 2.0) < 0.5 ? vec3(1.0, 0.78, 0.2) : vec3(0.25, 0.5, 1.0);
          vec3 saveC = vec3(0.3, 0.62, 1.0);
          vCol = mix(mix(idleC, goalC, wg), saveC, ws);
          vI = (0.5 + 1.1 * wg + 0.6 * ws) * (1.0 - 0.7 * uDim);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying float vT; varying vec3 vN, vV, vCol; varying float vI;
        void main(){
          float lv = length(vV), ln = length(vN);
          float f = (lv > 1e-3 && ln > 1e-3) ? abs(dot(vN / ln, vV / lv)) : 0.0;
          float edge = clamp(f, 0.0, 1.0); edge *= edge;                  // soft edges
          float along = smoothstep(0.0, 0.08, vT) * (1.0 - 0.55 * clamp(vT, 0.0, 1.0));
          float near = smoothstep(3.0, 9.0, lv);                           // never a wall of light in the lens
          float a = edge * along * near * vI * 0.4;
          gl_FragColor = vec4(vCol * a, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    return { geo: g, mat: m };
  }, [u, count]);
  useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
  return <mesh ref={(o) => { o?.layers.set(1); }} geometry={geo} material={mat} frustumCulled={false} renderOrder={3} />;
}
