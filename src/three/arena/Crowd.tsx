import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { STANDS, SEAT, rowPos, yawOf } from './layout';
import type { QualityConfig } from '../quality';
import { useThree } from '@react-three/fiber';
import { buildAtlas, Impostors, type Atlas } from './CrowdImpostors';
import { HeroCrowd, useCrowdVariants, zoneFor, inZone, type PeopleZone } from './CrowdPeople';

/** Uniforms that drive every spectator: all animation lives in the vertex shader, zero per-frame CPU work per person. */
export interface CrowdU {
  uTime: { value: number };
  uTension: { value: number };
  uJump: { value: THREE.Vector4 }; // start, duration, amplitude (m)
  uSave: { value: THREE.Vector4 }; // start, duration, amplitude, side (-1 | +1)
  uOoh: { value: THREE.Vector3 }; // start, duration, lean (rad)
  [k: string]: { value: unknown };
}
export const makeCrowdU = (): CrowdU => ({
  uTime: { value: 0 }, uTension: { value: 0 },
  uJump: { value: new THREE.Vector4(-99, 1, 0, 0) }, uSave: { value: new THREE.Vector4(-99, 1, 0, 1) }, uOoh: { value: new THREE.Vector3(-99, 1, 0) },
});

const GLSL_HEAD = /* glsl */`
attribute vec4 aRand; // phase, look, hop style, excitement threshold
attribute float aPart; // 0 shirt, 1 skin, 2 hair, 3 trousers
attribute float aSide; // -1/+1 arms, 0 body
uniform float uTime, uTension; uniform vec4 uJump, uSave; uniform vec3 uOoh;
vec3 skinTone(float t) { vec3 c = t < 0.22 ? vec3(0.93, 0.74, 0.6) : t < 0.5 ? vec3(0.82, 0.6, 0.44) : t < 0.76 ? vec3(0.6, 0.4, 0.28) : vec3(0.36, 0.23, 0.16); return pow(c, vec3(2.2)); }
vec3 hairTone(float t) { float h = fract(t * 7.31); vec3 c = h < 0.3 ? vec3(0.1, 0.07, 0.05) : h < 0.55 ? vec3(0.35, 0.22, 0.12) : h < 0.78 ? vec3(0.85, 0.7, 0.4) : h < 0.9 ? vec3(0.55, 0.22, 0.1) : vec3(0.65, 0.65, 0.68); return pow(c, vec3(2.2)); }
`;
const GLSL_COLOR = /* glsl */`
vec3 spCol = aPart < 0.5 ? instanceColor.rgb : aPart < 1.5 ? skinTone(aRand.y) : aPart < 2.5 ? hairTone(aRand.y) : vec3(0.03, 0.05, 0.1);
vec3 ipc = instanceMatrix[3].xyz;
float calm = 1.0 - 0.4 * (1.0 - smoothstep(2.0, 7.0, abs(ipc.x))) * (1.0 - smoothstep(-1.0, 0.0, ipc.z));
float spark = aRand.w > 0.95 ? 3.2 : 1.0;
if (aPart > 0.5 && aPart < 1.5) spCol *= 0.7;
vColor = spCol * 0.42 * spark * calm * (1.0 - 0.8 * smoothstep(0.8, 7.5, ipc.y));
`;
const GLSL_MOVE = /* glsl */`
vec3 transformed = vec3(position);
vec3 ip = instanceMatrix[3].xyz;
float ph = aRand.x * 6.2831853;
float tens = uTension;
float bob = sin(uTime * (2.2 + tens * 3.0) + ph) * (0.008 + 0.03 * tens * tens);
float lt = uTime - uJump.x - length(ip.xz) * 0.045 - aRand.x * 0.3; // ripples out from the goal
float env = (lt > 0.0 && lt < uJump.y) ? sin(3.14159 * lt / uJump.y) : 0.0;
float hop = env * uJump.z * abs(sin(lt * (9.0 + aRand.z * 4.0) + ph));
float ls = uTime - uSave.x - aRand.x * 0.4;
float envS = (ls > 0.0 && ls < uSave.y && ip.x * uSave.w > 0.0) ? sin(3.14159 * ls / uSave.y) : 0.0;
hop += envS * uSave.z * abs(sin(ls * 8.0 + ph));
float lo = uTime - uOoh.x - aRand.x * 0.25;
float lean = (lo > 0.0 && lo < uOoh.y) ? sin(3.14159 * lo / uOoh.y) * uOoh.z : 0.0;
float armUp = max(max(env, envS), smoothstep(aRand.w, aRand.w + 0.12, tens) * (0.6 + 0.4 * sin(uTime * 5.0 + ph)));
if (aSide != 0.0) {
  vec3 piv = vec3(aSide * 0.22, 0.78, 0.0);
  vec3 d = transformed - piv;
  float th = aSide * (0.12 + armUp * (2.75 + sin(uTime * 10.0 + ph) * 0.3));
  float c = cos(th), s = sin(th);
  transformed = piv + vec3(d.x * c - d.y * s, d.x * s + d.y * c, d.z);
}
if (lean != 0.0) {
  vec3 q = transformed - vec3(0.0, 0.15, 0.0);
  float c = cos(lean), s = sin(lean);
  transformed = vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c) + vec3(0.0, 0.15, 0.0);
}
transformed.y += bob + hop;
`;

function patch(m: THREE.Material, u: CrowdU, head: string, color: string, move: string) {
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + head)
      .replace('#include <color_vertex>', color)
      .replace('#include <begin_vertex>', move);
  };
  m.customProgramCacheKey = () => 'crowd' + head.length + move.length;
}

function lay(g: THREE.BufferGeometry, part: number | ((y: number) => number), side = 0) {
  const n = g.attributes.position.count, a = new Float32Array(n), s = new Float32Array(n);
  for (let i = 0; i < n; i++) { a[i] = typeof part === 'number' ? part : part(g.attributes.position.getY(i)); s[i] = side; }
  g.setAttribute('aPart', new THREE.BufferAttribute(a, 1)); g.setAttribute('aSide', new THREE.BufferAttribute(s, 1));
  g.deleteAttribute('uv');
  return g;
}

/** A seated spectator, seat surface at y = 0, looking down +z. ~76 tris (full) or ~32 (lite). */
export function personGeometry(full: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(lay(new THREE.CylinderGeometry(0.17, 0.2, 0.62, 6, 1, true).translate(0, 0.5, 0), 0));
  parts.push(lay(new THREE.BoxGeometry(0.36, 0.17, 0.4).translate(0, 0.09, 0.2), 3));
  const head = full ? new THREE.SphereGeometry(0.145, 6, 4) : new THREE.SphereGeometry(0.15, 5, 3);
  parts.push(lay(head.translate(0, 1.0, 0), (y) => (y > 1.0 + 0.02 ? 2 : 1)));
  if (full) for (const sd of [-1, 1]) parts.push(lay(new THREE.CylinderGeometry(0.05, 0.045, 0.5, 4, 2, true).translate(sd * 0.22, 0.78 - 0.25, 0), (y) => (y < 0.78 - 0.4 ? 1 : 0), sd));
  const g = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return g;
}

const hash = (n: number) => { n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d); n = Math.imul(n ^ (n >>> 12), 0x297a2d39); return ((n ^ (n >>> 15)) >>> 0) / 4294967296; };
const BLOCKS = ['#2a6db3', '#1d3f73', '#e9eef6', '#6fa8dc', '#c9d2e0', '#d64550', '#2a6db3', '#34495e'];
const YEL = new THREE.Color('#f5c518'), BLK = new THREE.Color('#4a5060');

export function shirtFor(stand: string, x: number, r: number, i: number, c: THREE.Color) {
  const blk = Math.floor(i / 6) * 131 + Math.floor(r / 3) * 17 + stand.length * 977;
  const home = stand === 'back' && Math.abs(x) < 9;
  if (hash(i * 13 + r * 29 + 5) < 0.3) c.set(BLOCKS[(hash(i * 3 + r * 11) * BLOCKS.length) | 0]);
  else if (home && hash(blk) < 0.8) {
    const k = hash(blk + 5);
    c.copy(k < 0.45 ? YEL : k < 0.7 ? BLK : (i + r) % 2 ? YEL : BLK);
  } else c.set(BLOCKS[(hash(blk + 9) * BLOCKS.length) | 0]);
  c.multiplyScalar(0.75 + hash(i * 31 + r * 7 + 1) * 0.4);
}

function buildPeople(stands: typeof STANDS, near: boolean, fill: number, geo: THREE.BufferGeometry, u: CrowdU, hero: PeopleZone | null = null) {
  const mats: THREE.Matrix4[] = [], cols: THREE.Color[] = [], rnd: number[] = [];
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), c = new THREE.Color();
  let id = 1;
  for (const s of stands) {
    if (s.near !== near) continue;
    const yaw = yawOf(s), n = Math.floor((s.b - s.a) / SEAT);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    for (let r = 0; r < s.rows; r++) for (let i = 0; i < n; i++) {
      id++;
      if (hash(id * 7 + 3) > fill) continue;
      rowPos(s, r, s.a + SEAT * (i + 0.5) + (hash(id) - 0.5) * 0.1, v);
      if (inZone(hero, s, r, v.x)) continue; // the detailed crowd sits here
      const m = new THREE.Matrix4().compose(v, q, one.setScalar(0.92 + hash(id + 11) * 0.2));
      mats.push(m); one.set(1, 1, 1);
      shirtFor(s.id, v.x, r, i, c); cols.push(c.clone());
      rnd.push(hash(id + 1), hash(id + 2), hash(id + 3), hash(id + 4));
    }
  }
  const mat = new THREE.MeshLambertMaterial();
  patch(mat, u, GLSL_HEAD, GLSL_COLOR, GLSL_MOVE);
  const mesh = new THREE.InstancedMesh(geo, mat, mats.length);
  mats.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, cols[i]); });
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(rnd), 4));
  mesh.frustumCulled = false; mesh.layers.set(1);
  return mesh;
}

/** Flags on poles, waving; a few dozen, in the stand colours. */
function buildFlags(fill: number, u: CrowdU) {
  const pole = new THREE.CylinderGeometry(0.014, 0.014, 1.3, 4, 1, true).translate(0, 0.65, 0);
  const cloth = new THREE.PlaneGeometry(0.5, 0.32, 4, 2).translate(0.25, 1.1, 0);
  for (const [g, p] of [[pole, 1], [cloth, 0]] as const) {
    const n = g.attributes.position.count;
    g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(n).fill(p), 1));
  }
  const geo = mergeGeometries([pole.toNonIndexed(), cloth.toNonIndexed()], false)!;
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPart; attribute vec2 aRand; uniform float uTime, uTension; uniform vec4 uJump;')
      .replace('#include <color_vertex>', 'vColor = aPart < 0.5 ? instanceColor.rgb : vec3(0.35); vColor *= 1.0 - 0.5 * smoothstep(1.5, 9.0, instanceMatrix[3].y);')
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);
float fl = uTime - uJump.x - length(instanceMatrix[3].xz) * 0.045; float cheer = (fl > 0.0 && fl < uJump.y) ? 1.0 : 0.0;
float wv = 0.05 + 0.09 * uTension + 0.12 * cheer;
if (aPart < 0.5) transformed.z += sin(position.x * 7.0 - uTime * (4.0 + 6.0 * cheer) + aRand.x * 6.28) * wv * position.x;
float sw = sin(uTime * (1.5 + 3.0 * cheer) + aRand.x * 6.28) * (0.08 + 0.3 * cheer); float cs = cos(sw), sn = sin(sw);
transformed = vec3(transformed.x * cs - (transformed.y) * sn, transformed.x * sn + transformed.y * cs, transformed.z);`);
  };
  const seats: THREE.Matrix4[] = [], cols: THREE.Color[] = [], rnd: number[] = [];
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
  const palette = ['#f5c518', '#f5c518', '#15171c', '#ffffff', '#2a6db3', '#d64550'];
  const want = Math.round(45 * fill);
  for (let k = 0; k < want; k++) {
    const s = STANDS[k % 3 === 2 ? (k % 2 ? 1 : 2) : 0];
    const r = 1 + Math.floor(hash(k * 5 + 1) * (s.rows - 2)), a = s.a + 1 + hash(k * 5 + 2) * (s.b - s.a - 2);
    rowPos(s, r, a, v).y += 0.15;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawOf(s) + (hash(k) - 0.5) * 0.6);
    seats.push(new THREE.Matrix4().compose(v, q, one.setScalar(0.9 + hash(k + 8) * 0.5)));
    cols.push(new THREE.Color(palette[(hash(k * 3 + 9) * palette.length) | 0])); rnd.push(hash(k + 33), 0);
  }
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(rnd), 2));
  const mesh = new THREE.InstancedMesh(geo, mat, seats.length);
  seats.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, cols[i]); });
  mesh.frustumCulled = false; mesh.layers.set(1);
  return mesh;
}

export function Crowd({ u, cfg }: { u: CrowdU; cfg: QualityConfig }) {
  const gl = useThree((t) => t.gl);
  const variants = useCrowdVariants();
  const hero = variants ? zoneFor(cfg) : null;
  // atlas of the glb people (built once); if that fails we keep the box crowd
  const atlas = useMemo<Atlas | null>(() => { if (!variants) return null; try { return buildAtlas(gl, variants); } catch (e) { console.warn('crowd atlas failed, using the box crowd', e); return null; } }, [gl, variants]);
  useEffect(() => () => atlas?.dispose(), [atlas]);
  const meshes = useMemo(() => {
    const list: THREE.InstancedMesh[] = [];
    if (!atlas) {
      const full = personGeometry(cfg.crowdArms), lite = personGeometry(false);
      list.push(buildPeople(STANDS, true, cfg.crowd, full, u, hero), buildPeople(STANDS, false, cfg.crowd * 0.8, lite, u));
    }
    list.push(buildFlags(cfg.crowd, u));
    return list;
  }, [cfg.crowd, cfg.crowdArms, u, hero?.rows, hero?.halfWidth, !!atlas]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => meshes.forEach((m) => { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.dispose(); }), [meshes]);
  return <>{meshes.map((m, i) => <primitive key={i} object={m} />)}
    {atlas && <Impostors atlas={atlas} fill={cfg.impostors} hero={hero} u={u} shirt={shirtFor} />}
    {variants && hero && <HeroCrowd variants={variants} u={u} cfg={cfg} shirt={shirtFor} />}</>;
}
