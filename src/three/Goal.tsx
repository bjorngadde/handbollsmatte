import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { GOAL_HALF, GOAL_H, POST, NET_DEPTH_TOP, NET_DEPTH_FLOOR } from './constants';
import type { GoalApi } from './types';
import { NetCloth } from './net';
import { useQuality } from './quality';

export type GoalHandle = GoalApi & { reset(): void };

// ---- procedural textures (module-level caches) ----
let stripeTex: THREE.CanvasTexture | null = null;
function stripes() {
  if (stripeTex) return stripeTex;
  const c = document.createElement('canvas'); c.width = 64; c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e63946'; g.fillRect(0, 0, 64, 256);
  g.fillStyle = '#f7f8fa'; g.fillRect(0, 256, 64, 256);
  // paint micro-wear: faint speckle so the gloss breaks up
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '40,0,10'},${0.02 + Math.random() * 0.04})`; g.fillRect(Math.random() * 64, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2); }
  stripeTex = new THREE.CanvasTexture(c);
  stripeTex.wrapS = stripeTex.wrapT = THREE.RepeatWrapping;
  stripeTex.colorSpace = THREE.SRGBColorSpace; stripeTex.anisotropy = 8;
  return stripeTex;
}

let netTex: THREE.CanvasTexture | null = null;
/** One tile of diamond-mesh net: cords along both diagonals with knots at the crossings, shaded like round cord. */
function netTexture() {
  if (netTex) return netTex;
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.lineCap = 'round';
  const cord = (x0: number, y0: number, x1: number, y1: number) => {
    // wide dark rim -> mid -> bright core gives a round, lit cord
    const passes: [number, string][] = [[26, '#7d8794'], [22, '#b9c2cd'], [16, '#e9eef4'], [9, '#ffffff'], [4, '#ffffff']];
    for (const [w, col] of passes) { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); }
  };
  for (const o of [-S, 0, S]) { cord(o, 0, o + S, S); cord(o, S, o + S, 0); } // wraps seamlessly
  const knot = (x: number, y: number) => {
    const r = g.createRadialGradient(x - 5, y - 6, 2, x, y, 25);
    r.addColorStop(0, '#ffffff'); r.addColorStop(0.55, '#d4dbe4'); r.addColorStop(1, '#7d8794');
    g.fillStyle = r; g.beginPath(); g.arc(x, y, 24, 0, 7); g.fill();
  };
  for (const x of [0, S]) for (const y of [0, S]) knot(x, y);
  knot(S / 2, S / 2);
  netTex = new THREE.CanvasTexture(c);
  netTex.wrapS = netTex.wrapT = THREE.RepeatWrapping;
  netTex.colorSpace = THREE.SRGBColorSpace; netTex.anisotropy = 8;
  return netTex;
}

/** A 8 x 8 cm beam with rounded edges along +Y, uv.y = distance / 0.4 so the stripes are 20 cm. */
function beamGeometry(length: number, phase: number) {
  const hw = POST / 2, rr = 0.009, seg = 4;
  const prof: [number, number, number, number][] = []; // x, y, nx, ny
  const corners: [number, number, number][] = [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]];
  for (const [sx, sy, q] of corners)
    for (let i = 0; i <= seg; i++) {
      const a = ((q * 90 + (i / seg) * 90) * Math.PI) / 180 + 0; // sweeps each quarter turn
      const nx = Math.cos(a), ny = Math.sin(a);
      prof.push([sx * (hw - rr) + nx * rr, sy * (hw - rr) + ny * rr, nx, ny]);
    }
  const N = prof.length, pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let r = 0; r < 2; r++) for (let i = 0; i < N; i++) {
    const [x, y, nx, ny] = prof[i];
    pos.push(x, r * length, y); nor.push(nx, 0, ny); uv.push(i / (N - 1), (r * length) / 0.4 + phase);
  }
  for (let i = 0; i < N - 1; i++) { const a = i, b = i + 1, c = N + i, d = N + i + 1; idx.push(a, c, b, b, c, d); }
  idx.push(N - 1, 2 * N - 1, 0, 0, 2 * N - 1, N); // close the ring between last and first profile point
  // end caps
  for (const [r, up] of [[0, -1], [1, 1]] as const) {
    const c0 = pos.length / 3; pos.push(0, r * length, 0); nor.push(0, up, 0); uv.push(0.5, (r * length) / 0.4 + phase);
    const base = c0 + 1;
    for (let i = 0; i < N; i++) { pos.push(prof[i][0], r * length, prof[i][1]); nor.push(0, up, 0); uv.push(0.5, (r * length) / 0.4 + phase); }
    for (let i = 0; i < N; i++) { const a = base + i, b = base + ((i + 1) % N); idx.push(c0, up > 0 ? b : a, up > 0 ? a : b); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function Tube({ a, b, r = 0.016 }: { a: [number, number, number]; b: [number, number, number]; r?: number }) {
  const { pos, quat, len } = useMemo(() => {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), d = vb.clone().sub(va);
    return { pos: va.clone().add(vb).multiplyScalar(0.5), quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()), len: d.length() };
  }, [a, b]);
  return <mesh position={pos} quaternion={quat} castShadow><cylinderGeometry args={[r, r, len, 12]} /><meshStandardMaterial color="#3b424b" metalness={0.85} roughness={0.42} /></mesh>;
}

const H = GOAL_HALF, Y = GOAL_H, P2 = POST / 2;
const BASE = 0.02;

export const Goal = forwardRef<GoalHandle>(function Goal(_, ref) {
  const q = useQuality();
  const cloth = useMemo(() => new NetCloth(), []);
  const frame = useRef<THREE.Group>(null);
  const netGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(cloth.vNode.length * 3);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(cloth.uv, 2));
    g.setIndex(new THREE.BufferAttribute(cloth.index, 1));
    return g;
  }, [cloth]);
  const fill = () => {
    const a = netGeo.attributes.position.array as Float32Array, v = cloth.vNode, p = cloth.p;
    for (let i = 0; i < v.length; i++) { a[i * 3] = p[v[i] * 3]; a[i * 3 + 1] = p[v[i] * 3 + 1]; a[i * 3 + 2] = p[v[i] * 3 + 2]; }
    netGeo.attributes.position.needsUpdate = true;
    netGeo.computeVertexNormals();
  };
  useMemo(fill, [cloth, netGeo]); // eslint-disable-line react-hooks/exhaustive-deps

  const postGeo = useMemo(() => beamGeometry(Y + POST, 0), []);
  const barLen = 2 * H + 2 * POST;
  const barGeo = useMemo(() => beamGeometry(barLen, -barLen / 2 / 0.4 + 0.25), [barLen]);
  const paint = useMemo(() => stripes(), []);
  const shake = useRef({ t: 9, amp: 0, dx: 0 });

  useImperativeHandle(ref, () => ({
    update(dt, ball) {
      if (cloth.update(dt, ball)) fill();
      const s = shake.current;
      if (frame.current && s.amp > 0) {
        s.t += dt;
        const k = s.amp * Math.exp(-s.t * 9) * Math.sin(s.t * Math.PI * 2 * 24);
        if (s.t > 1.2) { s.amp = 0; frame.current.rotation.set(0, 0, 0); frame.current.position.set(0, 0, 0); }
        else { frame.current.rotation.x = -k / Y; frame.current.rotation.z = (k * s.dx) / Y; }
      }
    },
    ring(point, speed) {
      shake.current = { t: 0, amp: Math.min(0.005, 0.0005 * speed + 0.0008), dx: Math.sign(point.x) * 0.5 };
      cloth.kick(point.x, point.y, point.z - 0.1, speed);
    },
    reset() { cloth.reset(); fill(); },
  }));

  const netMat = useMemo(() => new THREE.MeshStandardMaterial({
    map: netTexture(), alphaTest: 0.42, side: THREE.DoubleSide, color: '#f3f6fa', roughness: 0.8, metalness: 0,
    emissive: '#6d7f99', emissiveIntensity: 0.22, emissiveMap: netTexture(),
  }), []);
  const bx = H + P2;
  return (
    <group>
      <group ref={frame}>
        {[-1, 1].map((s) => (
          <mesh key={s} geometry={postGeo} position={[s * bx, 0, -P2]} castShadow receiveShadow>
            <meshPhysicalMaterial map={paint} roughness={0.38} clearcoat={0.6} clearcoatRoughness={0.18} />
          </mesh>
        ))}
        <mesh geometry={barGeo} position={[-bx - P2, Y + P2, -P2]} rotation={[0, 0, -Math.PI / 2]} castShadow receiveShadow>
          <meshPhysicalMaterial map={paint} roughness={0.38} clearcoat={0.6} clearcoatRoughness={0.18} />
        </mesh>
      </group>
      {/* rear frame, base frame and side supports (dark metal) */}
      <group>
        {[-1, 1].map((s) => (
          <group key={s}>
            <Tube a={[s * bx, BASE, -P2]} b={[s * bx, BASE, -NET_DEPTH_FLOOR]} r={0.02} />
            <Tube a={[s * bx, Y + P2, -POST]} b={[s * bx, Y + P2, -NET_DEPTH_TOP]} r={0.016} />
            <Tube a={[s * bx, Y + P2, -NET_DEPTH_TOP]} b={[s * bx, BASE, -NET_DEPTH_FLOOR]} r={0.016} />
          </group>
        ))}
        <Tube a={[-bx, BASE, -NET_DEPTH_FLOOR]} b={[bx, BASE, -NET_DEPTH_FLOOR]} r={0.02} />
        <Tube a={[-bx, Y + P2, -NET_DEPTH_TOP]} b={[bx, Y + P2, -NET_DEPTH_TOP]} r={0.016} />
      </group>
      <mesh geometry={netGeo} material={netMat} frustumCulled={false} castShadow={q !== 'low'} />
    </group>
  );
});
export default Goal;
