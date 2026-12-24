import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { STANDS, SEAT, rowPos, yawOf, type Stand } from './layout';
import { personGeometry, type CrowdU } from './Crowd';
import type { QualityConfig } from '../quality';

/**
 * Detailed low-poly spectators (the "hero" crowd) for the first rows in view of the camera; everything behind stays the cheap box crowd.
 *
 * Variant convention (crowd.glb or synthetic): a BufferGeometry in seat space (seat surface y = 0, facing +z) with
 *   - attribute `color` (vertex colour): r = shirt mask, g = skin mask, b = hair mask (all 0 = trousers / shoes, tinted dark)
 *   - morph target `cheer` (relative or absolute), arms up while still seated/standing
 * One InstancedMesh per variant. Per instance: matrix, instanceColor (shirt), aRand (phase, look, hop style, threshold).
 * The cheer morph is blended in the vertex shader per instance (no setMorphAt: one attribute read, same cost for every person).
 */
export interface PeopleZone { rows: number; halfWidth: number; stand: string }
export const zoneFor = (cfg: QualityConfig): PeopleZone | null => cfg.people ? { stand: 'back', rows: cfg.people.rows, halfWidth: cfg.people.halfWidth } : null;
export const inZone = (z: PeopleZone | null, s: Stand, r: number, x: number) => !!z && s.id === z.stand && r < z.rows && Math.abs(x) < z.halfWidth;

export const GLSL_PALETTE = /* glsl */`
vec3 skinTone(float t) { vec3 c = t < 0.22 ? vec3(0.93, 0.74, 0.6) : t < 0.5 ? vec3(0.82, 0.6, 0.44) : t < 0.76 ? vec3(0.6, 0.4, 0.28) : vec3(0.36, 0.23, 0.16); return pow(c, vec3(2.2)); }
vec3 hairTone(float t) { float h = fract(t * 7.31); vec3 c = h < 0.3 ? vec3(0.1, 0.07, 0.05) : h < 0.55 ? vec3(0.35, 0.22, 0.12) : h < 0.78 ? vec3(0.85, 0.7, 0.4) : h < 0.9 ? vec3(0.55, 0.22, 0.1) : vec3(0.65, 0.65, 0.68); return pow(c, vec3(2.2)); }
`;
const GLSL_HEAD = /* glsl */`
attribute vec4 aRand; attribute vec3 aCheerD;
uniform float uTime, uTension; uniform vec4 uJump, uSave; uniform vec3 uOoh;
${GLSL_PALETTE}
`;
const GLSL_COLOR = /* glsl */`
// vertex colour = region mask: mix the per-instance shirt / skin / hair tints by it
vec3 shirt = instanceColor.rgb, skin = skinTone(aRand.y) * 0.7, hair = hairTone(aRand.y), rest = vec3(0.05, 0.07, 0.13);
float mS = color.r, mK = color.g, mH = color.b, mR = clamp(1.0 - mS - mK - mH, 0.0, 1.0);
vec3 ipc = instanceMatrix[3].xyz;
float calm = 1.0 - 0.4 * (1.0 - smoothstep(2.0, 7.0, abs(ipc.x))) * (1.0 - smoothstep(-1.0, 0.0, ipc.z));
float spark = aRand.w > 0.95 ? 2.2 : 1.0;
vColor = (shirt * mS + skin * mK + hair * mH + rest * mR) * 0.95 * spark * calm * (1.0 - 0.5 * smoothstep(0.8, 8.0, ipc.y));
`;
const GLSL_MOVE = /* glsl */`
vec3 transformed = vec3(position);
vec3 ip = instanceMatrix[3].xyz;
float ph = aRand.x * 6.2831853;
float tens = uTension;
float bob = sin(uTime * (2.2 + tens * 3.0) + ph) * (0.008 + 0.03 * tens * tens);
float lt = uTime - uJump.x - length(ip.xz) * 0.045 - aRand.x * 0.3;
float env = (lt > 0.0 && lt < uJump.y) ? sin(3.14159 * lt / uJump.y) : 0.0;
float hop = env * uJump.z * abs(sin(lt * (9.0 + aRand.z * 4.0) + ph));
float ls = uTime - uSave.x - aRand.x * 0.4;
float envS = (ls > 0.0 && ls < uSave.y && ip.x * uSave.w > 0.0) ? sin(3.14159 * ls / uSave.y) : 0.0;
hop += envS * uSave.z * abs(sin(ls * 8.0 + ph));
float lo = uTime - uOoh.x - aRand.x * 0.25;
float lean = (lo > 0.0 && lo < uOoh.y) ? sin(3.14159 * lo / uOoh.y) * uOoh.z : 0.0;
float cheer = max(max(env, envS), smoothstep(aRand.w, aRand.w + 0.12, tens) * (0.6 + 0.4 * sin(uTime * 5.0 + ph)));
transformed += aCheerD * clamp(cheer, 0.0, 1.0) * (1.0 + 0.06 * sin(uTime * 10.0 + ph));
if (lean != 0.0) {
  vec3 q = transformed - vec3(0.0, 0.15, 0.0);
  float c = cos(lean), s = sin(lean);
  transformed = vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c) + vec3(0.0, 0.15, 0.0);
}
transformed.y += bob + hop;
`;

function makeMaterial(u: CrowdU) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + GLSL_HEAD)
      .replace('#include <color_vertex>', GLSL_COLOR)
      .replace('#include <begin_vertex>', GLSL_MOVE);
  };
  m.customProgramCacheKey = () => 'crowdPeople';
  return m;
}

/** A variant as the shader wants it: `color` masks, `aCheerD` = per-vertex offset to the cheer pose. */
export function prepareVariant(g: THREE.BufferGeometry, cheer: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, relative: boolean): THREE.BufferGeometry {
  const out = g.clone(); out.morphAttributes = {}; out.morphTargetsRelative = false;
  const n = g.attributes.position.count, d = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const c = [cheer.getX, cheer.getY, cheer.getZ][k].call(cheer, i), p = [g.attributes.position.getX, g.attributes.position.getY, g.attributes.position.getZ][k].call(g.attributes.position, i);
    d[i * 3 + k] = relative ? c : c - p;
  }
  out.setAttribute('aCheerD', new THREE.BufferAttribute(d, 3));
  const ca = out.attributes.color;
  if (ca && ca.itemSize !== 3) { // RGBA masks -> RGB so three declares vec3 vColor
    const c3 = new Float32Array(ca.count * 3); for (let i = 0; i < ca.count; i++) c3.set([ca.getX(i), ca.getY(i), ca.getZ(i)], i * 3);
    out.setAttribute('color', new THREE.BufferAttribute(c3, 3));
  }
  if (!out.attributes.color) throw new Error('crowd variant without vertex colours');
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'color', 'aCheerD'].includes(k)) out.deleteAttribute(k);
  return out;
}

/** Stand-in variant built from the box person (arms up by rotating the arm vertices): lets the system run before crowd.glb exists. */
export function syntheticVariant(seed: number): THREE.BufferGeometry {
  const base = personGeometry(true), n = base.attributes.position.count;
  const part = base.attributes.aPart as THREE.BufferAttribute, side = base.attributes.aSide as THREE.BufferAttribute;
  const col = new Float32Array(n * 3), cheer = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = part.getX(i); col.set([p === 0 ? 1 : 0, p === 1 ? 1 : 0, p === 2 ? 1 : 0], i * 3);
    let x = base.attributes.position.getX(i), y = base.attributes.position.getY(i); const z = base.attributes.position.getZ(i), sd = side.getX(i);
    if (sd !== 0) { const dx = x - sd * 0.22, dy = y - 0.78, th = sd * 2.9, c = Math.cos(th), s = Math.sin(th); x = sd * 0.22 + dx * c - dy * s; y = 0.78 + dx * s + dy * c; }
    cheer.set([x, y, z], i * 3);
  }
  void seed;
  base.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return prepareVariant(base, new THREE.BufferAttribute(cheer, 3), false);
}

const urls = import.meta.glob('../../assets/crowd/crowd.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
let loaded: Promise<THREE.BufferGeometry[] | null> | null = null;
/** Variants from src/assets/crowd/crowd.glb (every mesh with a `cheer` morph target and vertex colours), or null if the file is missing / off-spec. */
export function loadCrowdVariants(): Promise<THREE.BufferGeometry[] | null> {
  const url = Object.values(urls)[0];
  if (!url) return Promise.resolve(null);
  return loaded ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then((gltf) => {
    const out: THREE.BufferGeometry[] = [];
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const idx = m.morphTargetDictionary?.cheer, mt = m.geometry.morphAttributes.position;
      if (idx === undefined || !mt?.[idx]) return;
      // geometry only: node translations are preview offsets
      const g = m.geometry, rel = g.morphTargetsRelative, tgt = mt[idx];
      try { out.push(prepareVariant(g, tgt, rel)); } catch (e) { console.warn('crowd variant skipped', e); }
    });
    return out.length ? out : null;
  }).catch((e) => { console.warn('crowd.glb failed, using the box crowd', e); return null; });
}

const hash = (n: number) => { n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d); n = Math.imul(n ^ (n >>> 12), 0x297a2d39); return ((n ^ (n >>> 15)) >>> 0) / 4294967296; };

/** Build one InstancedMesh per variant for the seats in the zone. `shirt(i, r, x, out)` picks the shirt colour (shared with the box crowd). */
export function buildHeroPeople(variants: THREE.BufferGeometry[], zone: PeopleZone, fillAll: number, u: CrowdU, shirt: (stand: string, x: number, r: number, i: number, c: THREE.Color) => void) {
  const per = variants.map(() => ({ m: [] as THREE.Matrix4[], c: [] as THREE.Color[], r: [] as number[] }));
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), c = new THREE.Color();
  const s = STANDS.find((x) => x.id === zone.stand)!, n = Math.floor((s.b - s.a) / SEAT);
  q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawOf(s));
  let id = 1;
  for (let r = 0; r < zone.rows; r++) for (let i = 0; i < n; i++) {
    id++; // keep ids in step with the box crowd so the same seats are taken
    const a = s.a + SEAT * (i + 0.5);
    rowPos(s, r, a + (hash(id) - 0.5) * 0.1, v);
    if (Math.abs(v.x) >= zone.halfWidth || hash(id * 7 + 3) > fillAll) continue;
    const k = per[(hash(id + 21) * variants.length) | 0];
    k.m.push(new THREE.Matrix4().compose(v, q, one.setScalar(0.92 + hash(id + 11) * 0.2))); one.set(1, 1, 1);
    shirt(s.id, v.x, r, i, c); k.c.push(c.clone());
    k.r.push(hash(id + 1), hash(id + 2), hash(id + 3), hash(id + 4));
  }
  const mat = makeMaterial(u);
  return variants.flatMap((g, vi) => {
    const k = per[vi]; if (!k.m.length) return [];
    const geo = g.clone();
    geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(k.r), 4));
    const mesh = new THREE.InstancedMesh(geo, mat, k.m.length);
    k.m.forEach((m, j) => { mesh.setMatrixAt(j, m); mesh.setColorAt(j, k.c[j]); });
    mesh.frustumCulled = false; mesh.layers.set(1);
    return [mesh];
  });
}

/** Variants to use for the hero crowd: crowd.glb, or synthetic with ?crowd=people; null = box crowd only. */
export function useCrowdVariants(): THREE.BufferGeometry[] | null {
  const forceSynthetic = new URLSearchParams(location.search).get('crowd') === 'people';
  const [variants, setVariants] = useState<THREE.BufferGeometry[] | null>(null);
  useEffect(() => {
    let live = true;
    loadCrowdVariants().then((v) => { if (live) setVariants(v ?? (forceSynthetic ? [syntheticVariant(0), syntheticVariant(1)] : null)); });
    return () => { live = false; };
  }, [forceSynthetic]);
  return variants;
}

export function HeroCrowd({ variants, u, cfg, shirt }: { variants: THREE.BufferGeometry[]; u: CrowdU; cfg: QualityConfig; shirt: Parameters<typeof buildHeroPeople>[4] }) {
  const zone = zoneFor(cfg), fill = cfg.people?.fill ?? 0;
  const meshes = useMemo(() => (zone ? buildHeroPeople(variants, zone, fill, u, shirt) : []), [variants, zone?.rows, zone?.halfWidth, fill, u, shirt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => meshes.forEach((m) => { m.geometry.dispose(); m.dispose(); }), [meshes]);
  return <>{meshes.map((m, i) => <primitive key={i} object={m} />)}</>;
}
