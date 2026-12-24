import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BALL_R } from './constants';
import type { BallPhase, BallSim, BallViewApi } from './types';
import { useQuality } from './quality';

// ---- procedural handball textures (generated once) ----
const W = 1024, Hh = 512;
let cache: { map: THREE.CanvasTexture; normal: THREE.CanvasTexture; rough: THREE.CanvasTexture } | null = null;
const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hash3 = (x: number, y: number, z: number) => { let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

function ballTextures() {
  if (cache) return cache;
  const albedo = new Uint8ClampedArray(W * Hh * 4), height = new Float32Array(W * Hh), rough = new Uint8ClampedArray(W * Hh * 4);
  // tilt the 8-panel layout so no seam junction sits on the texture's pole
  const R = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.62, 0.4, 0.25));
  const e = R.elements, d = new THREE.Vector3();
  const yellow = [255, 224, 72], yellow2 = [255, 200, 45], navy = [24, 58, 118], white = [247, 249, 252], seamC = [34, 30, 32];
  const mix = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const G = 62; // pebble grid cells per unit radius: ~3 mm grip bumps
  for (let j = 0; j < Hh; j++) {
    const th = ((j + 0.5) / Hh) * Math.PI;
    for (let i = 0; i < W; i++) {
      const ph = ((i + 0.5) / W) * Math.PI * 2;
      const dx = -Math.cos(ph) * Math.sin(th), dy = Math.cos(th), dz = Math.sin(ph) * Math.sin(th);
      const x = e[0] * dx + e[4] * dy + e[8] * dz, y = e[1] * dx + e[5] * dy + e[9] * dz, z = e[2] * dx + e[6] * dy + e[10] * dz;
      const seam = Math.asin(Math.min(Math.abs(x), Math.abs(y), Math.abs(z)));
      const ax = Math.asin(Math.abs(x)), ay = Math.asin(Math.abs(y)), az = Math.asin(Math.abs(z));
      const K = 0.07, dm = -K * Math.log(Math.exp(-ax / K) + Math.exp(-ay / K) + Math.exp(-az / K)) + K * Math.log(3) * 0.5; // soft-min of the three seam distances: rounded triangle inset
      const neg = x * y * z < 0;
      // panel colour: yellow with a soft shade toward the seams; alternate panels get a navy inset with a white keyline
      let c = mix(yellow, yellow2, sstep(0.45, 0.05, seam) * 0.6);
      if (neg) { c = mix(c, white, sstep(0.145, 0.155, dm) * (1 - sstep(0.185, 0.195, dm))); c = mix(c, navy, sstep(0.195, 0.205, dm)); }
      else { c = mix(c, navy, sstep(0.17, 0.176, dm) * (1 - sstep(0.19, 0.196, dm))); }
      const s = 1 - sstep(0.011, 0.019, seam);
      c = mix(c, seamC, s);
      // pebble grip (3d cellular bumps)
      const px = dx * G, py = dy * G, pz = dz * G;
      const cx = Math.floor(px - 0.5), cy = Math.floor(py - 0.5), cz = Math.floor(pz - 0.5);
      let hb = 0;
      for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let k = 0; k < 2; k++) {
        const ix = cx + a, iy = cy + b, iz = cz + k;
        const fx = ix + 0.2 + 0.6 * hash3(ix, iy, iz) - px, fy = iy + 0.2 + 0.6 * hash3(iy, iz, ix + 7) - py, fz = iz + 0.2 + 0.6 * hash3(iz, ix, iy + 13) - pz;
        const dd = (fx * fx + fy * fy + fz * fz) / 0.5;
        if (dd < 1) hb = Math.max(hb, (1 - dd) * (1 - dd));
      }
      const o = (j * W + i) * 4, o1 = j * W + i;
      const shade = 0.93 + 0.07 * hb;
      albedo[o] = c[0] * shade; albedo[o + 1] = c[1] * shade; albedo[o + 2] = c[2] * shade; albedo[o + 3] = 255;
      height[o1] = hb * 0.55 * (1 - s) - s * 1.4;
      const r = 0.52 + 0.1 * (1 - hb) + 0.3 * s;
      rough[o] = rough[o + 1] = rough[o + 2] = r * 255; rough[o + 3] = 255;
    }
  }
  const norm = new Uint8ClampedArray(W * Hh * 4);
  for (let j = 0; j < Hh; j++) for (let i = 0; i < W; i++) {
    const h = (ii: number, jj: number) => height[Math.min(Hh - 1, Math.max(0, jj)) * W + ((ii + W) % W)];
    const gx = (h(i + 1, j) - h(i - 1, j)) * 1.4, gy = (h(i, j + 1) - h(i, j - 1)) * 1.4;
    const l = Math.hypot(gx, gy, 1), o = (j * W + i) * 4;
    norm[o] = (-gx / l * 0.5 + 0.5) * 255; norm[o + 1] = (gy / l * 0.5 + 0.5) * 255; norm[o + 2] = (1 / l * 0.5 + 0.5) * 255; norm[o + 3] = 255;
  }
  const tex = (data: Uint8ClampedArray, srgb: boolean) => {
    const c = document.createElement('canvas'); c.width = W; c.height = Hh;
    c.getContext('2d')!.putImageData(new ImageData(data as never, W, Hh), 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8;
    return t;
  };
  cache = { map: tex(albedo, true), normal: tex(norm, false), rough: tex(rough, false) };
  return cache;
}

let softTex: THREE.CanvasTexture | null = null, ringTex: THREE.CanvasTexture | null = null;
function radial(stops: [number, string][]) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d')!, r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  stops.forEach(([o, col]) => r.addColorStop(o, col));
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const soft = () => softTex ??= radial([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
const ring = () => ringTex ??= radial([[0, 'rgba(255,255,255,0)'], [0.62, 'rgba(255,255,255,0)'], [0.8, 'rgba(255,255,255,1)'], [0.88, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']]);

const TRAIL = 16;
const _q = new THREE.Quaternion(), _a = new THREE.Vector3(), _t = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Vector3();

export const Ball = forwardRef<BallViewApi>(function Ball(_, ref) {
  const quality = useQuality();
  const camera = useThree((s) => s.camera);
  const tx = useMemo(() => ballTextures(), []);
  const root = useRef<THREE.Group>(null), mesh = useRef<THREE.Mesh>(null), blob = useRef<THREE.Mesh>(null);
  const halo = useRef<THREE.Sprite>(null), floorRing = useRef<THREE.Mesh>(null), trail = useRef<THREE.Mesh>(null);
  const clock = useRef(0);
  const hist = useRef<{ pts: THREE.Vector3[]; n: number; last: BallPhase }>({ pts: Array.from({ length: TRAIL }, () => new THREE.Vector3()), n: 0, last: 'hidden' });
  const trailGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRAIL * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < TRAIL - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    g.setIndex(idx); g.setDrawRange(0, 0);
    return g;
  }, []);

  useImperativeHandle(ref, () => ({
    sync(dt, sim: BallSim, phase: BallPhase) {
      const r = root.current, m = mesh.current;
      if (!r || !m) return;
      r.visible = phase !== 'hidden';
      if (!r.visible) return;
      clock.current += dt;
      const t = clock.current, hs = hist.current;
      const ready = phase === 'ready', drag = phase === 'drag';
      const bob = ready ? Math.sin(t * 2.2) * 0.03 : 0;
      m.position.set(sim.pos.x, sim.pos.y + bob, sim.pos.z);
      // roll: integrate the spin as a rotation about its own axis
      if (ready || drag) _a.set(0.25, 0.9, 0.1); else _a.copy(sim.spin);
      const w = _a.length();
      if (w > 1e-4) { _q.setFromAxisAngle(_a.divideScalar(w), w * dt); m.quaternion.premultiply(_q); }
      // floor blob that sharpens as the ball nears the floor
      const h = Math.max(0, sim.pos.y - BALL_R);
      if (blob.current) {
        blob.current.position.set(sim.pos.x, 0.004, sim.pos.z);
        const s = BALL_R * 2.5 * (1 + h * 0.55);
        blob.current.scale.set(s, s, 1);
        (blob.current.material as THREE.MeshBasicMaterial).opacity = 0.62 / (1 + h * 2.4);
      }
      // inviting pulse while ready
      const on = ready || drag;
      if (halo.current) {
        halo.current.visible = on;
        const p = 1 + 0.12 * Math.sin(t * 3.2);
        halo.current.position.copy(m.position);
        halo.current.scale.setScalar(BALL_R * (drag ? 5 : 4.2) * p);
        halo.current.material.opacity = (drag ? 0.4 : 0.22) + 0.08 * Math.sin(t * 3.2);
      }
      if (floorRing.current) {
        floorRing.current.visible = on;
        floorRing.current.position.set(sim.pos.x, 0.006, sim.pos.z);
        const p = (t * 0.7) % 1;
        floorRing.current.scale.setScalar(0.6 + p * 0.7);
        (floorRing.current.material as THREE.MeshBasicMaterial).opacity = Math.sin(p * Math.PI) * 0.3;
      }
      // speed ribbon
      const tr = trail.current;
      if (tr) {
        const speed = sim.vel.length();
        if (phase === 'flying' && quality !== 'low' && speed > 6) {
          if (hs.last !== 'flying') hs.n = 0;
          // shift history
          const last = hs.pts[TRAIL - 1];
          for (let i = TRAIL - 1; i > 0; i--) hs.pts[i] = hs.pts[i - 1];
          hs.pts[0] = last.copy(m.position); hs.n = Math.min(TRAIL, hs.n + 1);
          const pos = trailGeo.attributes.position.array as Float32Array, col = trailGeo.attributes.color.array as Float32Array;
          const n = hs.n;
          for (let i = 0; i < n; i++) {
            const p = hs.pts[i], nx = hs.pts[Math.min(n - 1, i + 1)], pv = hs.pts[Math.max(0, i - 1)];
            _t.subVectors(pv, nx); if (_t.lengthSq() < 1e-8) _t.set(0, 0, 1);
            _c.subVectors(camera.position, p);
            _s.crossVectors(_t, _c).normalize();
            const f = i / (TRAIL - 1), wd = BALL_R * 0.95 * (1 - f * 0.85);
            pos.set([p.x + _s.x * wd, p.y + _s.y * wd, p.z + _s.z * wd, p.x - _s.x * wd, p.y - _s.y * wd, p.z - _s.z * wd], i * 6);
            const al = Math.pow(1 - f, 1.6) * 0.42 * Math.min(1, (speed - 6) / 6);
            col.set([1, 0.88, 0.45, al, 1, 0.88, 0.45, al], i * 8);
          }
          trailGeo.attributes.position.needsUpdate = trailGeo.attributes.color.needsUpdate = true;
          trailGeo.setDrawRange(0, Math.max(0, n - 1) * 6);
          tr.visible = true;
        } else { tr.visible = false; hs.n = 0; }
      }
      hs.last = phase;
    },
  }), [camera, quality, trailGeo]);

  return (
    <group ref={root} visible={false}>
      <mesh ref={mesh} castShadow>
        <sphereGeometry args={[BALL_R, 64, 48]} />
        <meshPhysicalMaterial map={tx.map} normalMap={tx.normal} normalScale={new THREE.Vector2(0.85, 0.85)} roughnessMap={tx.rough} roughness={1} metalness={0} clearcoat={0.15} clearcoatRoughness={0.4} envMapIntensity={0.9} />
      </mesh>
      <mesh ref={blob} rotation-x={-Math.PI / 2} renderOrder={1}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial map={soft()} color="#02060f" transparent opacity={0.5} depthWrite={false} />
      </mesh>
      <sprite ref={halo} visible={false} renderOrder={2}>
        <spriteMaterial map={soft()} color="#ffe27a" transparent opacity={0.3} blending={THREE.AdditiveBlending} depthWrite={false} />
      </sprite>
      <mesh ref={floorRing} rotation-x={-Math.PI / 2} visible={false} renderOrder={1}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial map={ring()} color="#ffe27a" transparent opacity={0.4} blending={THREE.AdditiveBlending} depthWrite={false} />
      </mesh>
      <mesh ref={trail} geometry={trailGeo} frustumCulled={false} visible={false} renderOrder={3}>
        <meshBasicMaterial vertexColors transparent blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
});
export default Ball;
