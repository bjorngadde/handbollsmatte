import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** quality scale for tessellation (set before building) */
export const Q = { f: 1 };
const qs = (n: number) => Math.max(8, Math.round(n * Q.f));

/** Pure geometry builders (no DOM, usable from Node). Limbs hang along -Y from their joint; ends are spheres centred on the joints. */
export function limbGeo(len: number, r: (t: number) => number, seg0 = 32, rings0 = 18) {
  const seg = qs(seg0), rings = Math.max(3, Math.round(rings0 * Math.max(0.6, Q.f)));
  const pts: THREE.Vector2[] = [];
  const r1 = r(1), r0 = r(0);
  for (let i = 0; i <= 8; i++) { const b = (i / 8) * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, r1 * Math.cos(b)), -len - r1 * Math.sin(b))); }
  for (let i = 1; i < rings; i++) { const t = 1 - i / rings; pts.push(new THREE.Vector2(r(t), -t * len)); }
  for (let i = 0; i <= 8; i++) { const a = (1 - i / 8) * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, r0 * Math.cos(a)), r0 * Math.sin(a))); }
  return new THREE.LatheGeometry(pts, seg);
}
export const taper = (r0: number, r1: number, bulge = 0, at = 0.35) => (t: number) => r0 + (r1 - r0) * t + bulge * Math.exp(-Math.pow((t - at) / 0.22, 2));

/** Lathe through a smooth spline of (radius, y) control points, then stretched in x/z with correct normals. */
export function profileGeo(ctrl: [number, number][], sx = 1, sz = 1, seg0 = 64, samples = 90, open = false) {
  const seg = qs(seg0);
  const spl = new THREE.SplineCurve(ctrl.map(([r, y]) => new THREE.Vector2(r, y)));
  const pts = spl.getPoints(samples).map((p) => new THREE.Vector2(Math.max(1e-4, p.x), p.y));
  const g = new THREE.LatheGeometry(pts, seg);
  void open;
  return scaleGeo(g, sx, 1, sz);
}
export function scaleGeo(g: THREE.BufferGeometry, sx: number, sy: number, sz: number) {
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    p.setXYZ(i, p.getX(i) * sx, p.getY(i) * sy, p.getZ(i) * sz);
    if (n) { const x = n.getX(i) / sx, y = n.getY(i) / sy, z = n.getZ(i) / sz, l = Math.hypot(x, y, z) || 1; n.setXYZ(i, x / l, y / l, z / l); }
  }
  g.computeBoundingSphere();
  return g;
}
export function ellipsoid(rx: number, ry: number, rz: number, ws = 40, hs = 24) {
  return scaleGeo(new THREE.SphereGeometry(1, qs(ws), qs(hs)), rx, ry, rz);
}
export function at<T extends THREE.BufferGeometry>(g: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
  return g;
}
export function merge(list: THREE.BufferGeometry[]) {
  const l = list.map((g) => { const c = g.index ? g : g; return c; });
  for (const g of l) { for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); }
  return mergeGeometries(l, false)!;
}

/** Head: displaced sphere with jaw taper, chin and cheeks. Head-local, joint at the neck top, centre ~ (0,.135,.01). */
export const HEAD_C = new THREE.Vector3(0, 0.135, 0.01);
const HR = { x: 0.118, y: 0.138, z: 0.128 };
export function headPoint(dx: number, dy: number, dz: number, out: THREE.Vector3, grow = 0) {
  let x = dx * HR.x, y = dy * HR.y, z = dz * HR.z;
  if (dy < 0) {
    const t = Math.pow(Math.min(1, -dy), 1.4);
    x *= 1 - 0.2 * t; z *= 1 - 0.06 * t;
    if (dz > 0) z += 0.02 * t * dz;
  }
  x *= 1 + 0.07 * Math.exp(-Math.pow((dy + 0.3) / 0.28, 2)); // cheeks
  if (dz < 0) z *= 1.04;
  out.set(x, y, z);
  if (grow) out.addScaledVector(new THREE.Vector3(dx, dy, dz), grow);
  return out.add(HEAD_C);
}
export function headGeo() {
  const g = new THREE.SphereGeometry(1, qs(96), qs(64));
  g.deleteAttribute('uv');
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { headPoint(p.getX(i), p.getY(i), p.getZ(i), v); p.setXYZ(i, v.x, v.y, v.z); }
  g.deleteAttribute('normal');
  const m = mergeGeometriesIndexed(g);
  m.computeVertexNormals();
  return m;
}
function mergeGeometriesIndexed(g: THREE.BufferGeometry) {
  // weld duplicate seam/pole vertices so normals are smooth
  const p = g.attributes.position, map = new Map<string, number>(), pos: number[] = [], remap = new Uint32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)},${p.getZ(i).toFixed(5)}`;
    let j = map.get(k);
    if (j === undefined) { j = pos.length / 3; map.set(k, j); pos.push(p.getX(i), p.getY(i), p.getZ(i)); }
    remap[i] = j;
  }
  const idx = Array.from(g.index!.array as ArrayLike<number>, (a) => remap[a]);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  return out;
}

/** Sculpted hair cap: follows the head, thick on top with a quiff, sinks into the skull below the hairline. */
export function hairGeo() {
  const g = new THREE.SphereGeometry(1, qs(128), qs(80));
  g.deleteAttribute('uv');
  const p = g.attributes.position, v = new THREE.Vector3(), d = new THREE.Vector3();
  const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let i = 0; i < p.count; i++) {
    d.set(p.getX(i), p.getY(i), p.getZ(i));
    const az = Math.atan2(d.x, d.z), front = Math.max(0, Math.cos(az)), side = Math.abs(Math.sin(az));
    // hairline height: high on the forehead, a little lower at the temples, low at the back of the neck
    const hl = 0.42 - 0.12 * Math.pow(front, 2) * 0 + (front > 0 ? 0.28 * Math.pow(front, 1.5) : 0) - (d.z < 0 ? 0.65 * Math.pow(-Math.cos(az), 1.2) : 0) + (side > 0.75 && d.y < 0.5 ? 0.1 : 0);
    const k = sm(hl - 0.02, hl + 0.2, d.y); // 0 under the hairline
    const th = 0.034 * k + 0.022 * k * k;
    const quiff = 0.05 * Math.exp(-Math.pow(Math.acos(Math.min(1, Math.max(-1, d.dot(new THREE.Vector3(0.18, 0.8, 0.58).normalize())))) / 0.42, 2)) + 0.012 * Math.exp(-Math.pow(Math.acos(Math.min(1, Math.max(-1, d.dot(new THREE.Vector3(-0.5, 0.75, 0.2).normalize())))) / 0.5, 2));
    const swirl = (0.0045 * Math.sin(az * 11 + d.y * 9) + 0.003 * Math.sin(az * 23 - d.y * 13 + 1)) * k;
    const grow = (th + quiff * k + swirl) - (1 - k) * 0.012;
    headPoint(d.x, d.y, d.z, v, grow);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.deleteAttribute('normal');
  const m = mergeGeometriesIndexed(g);
  m.computeVertexNormals();
  return m;
}

/** Mouth patch hugging the lower face. UV spans the patch. */
export const MOUTH = { az: 0.72, e0: -1.02, e1: -0.2 };
export function mouthPatchGeo() {
  const W = 28, H = 20, pos: number[] = [], uv: number[] = [], idx: number[] = [], v = new THREE.Vector3();
  for (let j = 0; j <= H; j++) for (let i = 0; i <= W; i++) {
    const az = (i / W - 0.5) * 2 * MOUTH.az, el = MOUTH.e0 + (j / H) * (MOUTH.e1 - MOUTH.e0);
    headPoint(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el), v, 0.0012);
    pos.push(v.x, v.y, v.z); uv.push(i / W, j / H);
  }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const a = j * (W + 1) + i, b = a + 1, c = a + W + 1, d = c + 1; idx.push(a, b, d, a, d, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
