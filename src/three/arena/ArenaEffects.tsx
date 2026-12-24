import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { STANDS, rowPos, SEAT } from './layout';
import { contactTarget } from './fx';
import { GOAL_HALF, POST } from '../constants';

const hash = (n: number) => { n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d); n = Math.imul(n ^ (n >>> 12), 0x297a2d39); return ((n ^ (n >>> 15)) >>> 0) / 4294967296; };

/** uBurst = (start, duration, strength); uBeam = (goal start, goal duration, save start, save duration); uDim = drag dim 0..1 */
export interface FxU { uTime: { value: number }; uBurst: { value: THREE.Vector3 }; uPx: { value: number }; uTension: { value: number }; uBeam: { value: THREE.Vector4 }; uDim: { value: number } }
export const makeFxU = (): FxU => ({ uTime: { value: 0 }, uBurst: { value: new THREE.Vector3(-99, 1, 1) }, uPx: { value: 600 }, uTension: { value: 0 }, uBeam: { value: new THREE.Vector4(-99, 1, -99, 1) }, uDim: { value: 0 } });

const STAR = /* glsl */`
float star(vec2 p, float arm) { float r = length(p); float g = exp(-r * r * 14.0); float cross = exp(-abs(p.x) * 34.0) * exp(-abs(p.y) * 3.5) + exp(-abs(p.y) * 34.0) * exp(-abs(p.x) * 3.5);
  return g * 0.9 + cross * arm; }`;

/** Crowd camera flashes: one Points draw. Each spectator-phone blinks now and then; a goal/save makes a burst ripple through. */
export function Flashes({ u, count }: { u: FxU; count: number }) {
  const { geo, mat } = useMemo(() => {
    const pos = new Float32Array(count * 3), rnd = new Float32Array(count * 4), v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const s = STANDS[hash(i * 3 + 1) < 0.34 ? 0 : hash(i * 3 + 2) < 0.5 ? 1 : 2];
      const r = 1 + Math.floor(hash(i * 7 + 5) * (s.rows - 1)), a = s.a + hash(i * 11 + 3) * (s.b - s.a);
      rowPos(s, r, Math.round(a / SEAT) * SEAT, v); v.y += 1.15;
      pos.set([v.x, v.y, v.z], i * 3); rnd.set([hash(i), hash(i + 99), hash(i + 199), hash(i + 299)], i * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
    const m = new THREE.ShaderMaterial({
      uniforms: u as unknown as Record<string, THREE.IUniform>, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `attribute vec4 aRand; uniform float uTime, uPx, uTension; uniform vec3 uBurst; varying float vI; varying float vS;
        void main(){
          float bt = uTime - uBurst.x - length(position.xz) * 0.03; // burst ripples out from the goal
          float burst = (bt > 0.0 && bt < uBurst.y) ? sin(3.14159 * bt / uBurst.y) * uBurst.z : 0.0;
          float tens = clamp(uTension, 0.0, 1.0);
          // idle sparkle, a crackle while the player drags, a storm on a result
          float rate = 0.12 + aRand.y * 0.22 + tens * (0.5 + aRand.z * 1.6) * step(aRand.w, 0.55) + burst * (2.0 + aRand.z * 4.0) * step(aRand.w, 0.45 + burst * 0.45);
          float t = uTime * rate + aRand.x * 40.0; float f = fract(t);
          float w = min(0.16 * rate, 0.6); float k = f < w ? 1.0 - f / w : 0.0; vI = k * k;
          vS = 0.7 + aRand.y * 0.6 + step(0.9, aRand.z) * 0.6;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = max(-mv.z, 0.5);
          gl_PointSize = vI > 0.001 ? clamp(uPx * 0.14 * vS * (0.6 + 0.4 * vI) / dist * 4.0, 10.0, 150.0) : 0.0;
        }`,
      fragmentShader: `varying float vI; varying float vS; ${STAR}
        void main(){ vec2 p = (gl_PointCoord - 0.5) * 2.0; float r2 = dot(p, p);
          float core = exp(-r2 * 70.0) * 5.0;                // short bright core
          float halo = exp(-r2 * 6.0) * 0.55;                 // soft halo that blooms
          float rays = (exp(-abs(p.x) * 40.0) * exp(-abs(p.y) * 3.0) + exp(-abs(p.y) * 40.0) * exp(-abs(p.x) * 3.0)) * 1.2; // glint cross
          float a = (core + halo + rays) * vI * smoothstep(1.0, 0.7, length(p));
          gl_FragColor = vec4(vec3(1.0, 0.97, 0.9) * a * 1.6, 1.0); }`,
    });
    return { geo: g, mat: m };
  }, [count, u]);
  useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
  const size = useThree((s) => s.size), gl = useThree((s) => s.gl);
  useFrame(() => { u.uPx.value = size.height * gl.getPixelRatio(); });
  return <points ref={(o) => { o?.layers.set(1); }} geometry={geo} material={mat} frustumCulled={false} renderOrder={5} />;
}

/** Soft anamorphic flare on every ceiling rig panel (high tier): one Points draw, world-sized sprites. */
export function RigFlares({ pos }: { pos: [number, number, number][] }) {
  const { geo, mat } = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.flat()), 3));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uPx: { value: 600 } },
      vertexShader: `uniform float uPx; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPx * 0.5 * 9.0 / -mv.z, 8.0, 360.0) * step(0.0, -mv.z); }`,
      fragmentShader: `${STAR} void main(){ vec2 p = (gl_PointCoord - 0.5) * 2.0; p.y *= 3.2; float a = star(p * vec2(0.55, 0.55), 0.0) * 0.22 + exp(-abs(p.y) * 18.0) * exp(-abs(p.x) * 2.6) * 0.16;
        gl_FragColor = vec4(vec3(0.7, 0.82, 1.0) * a, 1.0); }`,
    });
    return { geo: g, mat: m };
  }, [pos]);
  useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
  const size = useThree((s) => s.size), gl = useThree((s) => s.gl);
  useFrame(() => { mat.uniforms.uPx.value = size.height * gl.getPixelRatio(); });
  return <points geometry={geo} material={mat} frustumCulled={false} renderOrder={4} />;
}

/** The board light spilling onto the floor in front of the LED boards (additive, fades over ~2 m). Colour follows the LED mode. */
export function LedSpill({ colorRef }: { colorRef: React.MutableRefObject<THREE.Color> }) {
  const { geo, mat } = useMemo(() => {
    const P: number[] = [], D: number[] = [], I: number[] = [];
    const strip = (x0: number, z0: number, x1: number, z1: number, nx: number, nz: number, d: number) => {
      const b = P.length / 3;
      P.push(x0, 0, z0, x1, 0, z1, x1 + nx * d, 0, z1 + nz * d, x0 + nx * d, 0, z0 + nz * d); D.push(0, 0, 1, 1);
      I.push(b, b + 2, b + 1, b, b + 3, b + 2); // faces up
    };
    strip(-13.6, -3, 13.6, -3, 0, 1, 2.2);
    strip(-13.6, -3, -13.6, 43.4, 1, 0, 2.0);
    strip(13.6, -3, 13.6, 43.4, -1, 0, 2.0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aD', new THREE.Float32BufferAttribute(D, 1)); g.setIndex(I);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      uniforms: { uCol: { value: new THREE.Color(0.2, 0.4, 1) } },
      vertexShader: `attribute float aD; varying float vD; void main(){ vD = aD; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uCol; varying float vD; void main(){ float a = pow(max(1.0 - vD, 0.0), 2.4); gl_FragColor = vec4(uCol * a, 1.0); }`,
    });
    return { geo: g, mat: m };
  }, []);
  useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
  useFrame(() => { (mat.uniforms.uCol.value as THREE.Color).copy(colorRef.current); });
  return <mesh geometry={geo} material={mat} position={[0, 0.02, 0]} renderOrder={2} frustumCulled={false} />;
}

let blobTex: THREE.CanvasTexture | null = null;
const blobTexture = () => blobTex ??= (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const c = cv.getContext('2d')!, g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.35, 'rgba(0,0,0,0.6)'); g.addColorStop(0.7, 'rgba(0,0,0,0.16)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
})();

/** Fake ambient occlusion: soft dark blobs where things meet the floor (post feet, under the net, under the keeper). Two draws. */
export function ContactBlobs() {
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.5, fog: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), []);
  const keeper = useMemo(() => new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat), [mat]);
  useFrame(() => { keeper.position.set(contactTarget.x, 0.025, contactTarget.z); keeper.visible = contactTarget.active; });
  const goal = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), parts: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) parts.push(g.clone().scale(0.55, 1, 0.55).translate(sx * (GOAL_HALF + POST / 2), 0, 0));
    parts.push(g.clone().scale(GOAL_HALF * 2 + 0.7, 1, 0.5).translate(0, 0, 0)); // under the front of the frame / goal line
    const m = new THREE.BufferGeometry(); // tiny merge by hand (3 quads)
    const P: number[] = [], U: number[] = [], I: number[] = []; let b = 0;
    for (const p of parts) { const a = p.attributes.position, uv = p.attributes.uv; for (let i = 0; i < a.count; i++) { P.push(a.getX(i), 0, a.getZ(i)); U.push(uv.getX(i), uv.getY(i)); } p.index!.array.forEach((k) => I.push(k + b)); b += a.count; }
    m.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); m.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); m.setIndex(I);
    return m;
  }, []);
  return (
    <>
      <mesh geometry={goal} material={mat} position={[0, 0.024, 0]} renderOrder={3} />
      <primitive object={keeper} scale={[1.15, 1, 0.95]} renderOrder={3} />
    </>
  );
}

let poolTex: THREE.CanvasTexture | null = null;
const poolTexture = () => poolTex ??= (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const c = cv.getContext('2d')!, g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
})();

/** The "penalty moment" spotlight: a warm pool of light on the floor in front of the goal that fades in while the player drags. */
export function SpotPool({ u }: { u: FxU }) {
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: poolTexture(), color: new THREE.Color(1.0, 0.86, 0.62), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), []);
  const geo = useMemo(() => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), []);
  useFrame(() => { mat.opacity = 0.55 * u.uDim.value; mat.visible = mat.opacity > 0.003; });
  return <mesh geometry={geo} material={mat} position={[0, 0.03, 1.6]} scale={[7.5, 1, 6.5]} renderOrder={2} />;
}
