import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Stands round the court. A stand is a set of rows; row r sits r*pitch further back and r*rise higher. */
export interface Stand {
  id: string;
  o: [number, number]; // x,z of the centre of row 0, on the line a=0
  along: [number, number]; // unit vector along a row
  back: [number, number]; // unit vector from row r to row r+1 (away from the court)
  a: number; b: number; // row extent along `along`
  rows: number;
  near: boolean; // gets the detailed spectator mesh
}
export const PITCH = 0.85, RISE = 0.55, BASE = 0.45, SEAT = 0.6;
export const STANDS: Stand[] = [
  { id: 'back', o: [0, -4.3], along: [1, 0], back: [0, -1], a: -26, b: 26, rows: 14, near: true },
  { id: 'left', o: [-14.4, 0], along: [0, 1], back: [-1, 0], a: -3.4, b: 44.6, rows: 12, near: true },
  { id: 'right', o: [14.4, 0], along: [0, 1], back: [1, 0], a: -3.4, b: 44.6, rows: 12, near: true },
  { id: 'end', o: [0, 44.4], along: [1, 0], back: [0, 1], a: -26, b: 26, rows: 10, near: false },
];

export const rowPos = (s: Stand, r: number, a: number, out = new THREE.Vector3()) =>
  out.set(s.o[0] + s.along[0] * a + s.back[0] * r * PITCH, BASE + r * RISE, s.o[1] + s.along[1] * a + s.back[1] * r * PITCH);

/** Local +z of a spectator looks back toward the court. */
export const yawOf = (s: Stand) => Math.atan2(-s.back[0], -s.back[1]);

/** Crowd-ish speckle for the concrete under the real spectators: it is what the floor reflection sees. */
export function speckleTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#10192b'; c.fillRect(0, 0, 256, 256);
  const cols = ['#e8b830', '#1b1f2a', '#2d63ad', '#e8ecf4', '#2a4f86', '#d6d9e0', '#c23a45', '#e8b830'];
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const cx = x * 32 + 16 + (rnd() - 0.5) * 6, cy = y * 32 + 18;
    c.fillStyle = cols[(rnd() * cols.length) | 0]; c.beginPath(); c.roundRect(cx - 11, cy, 22, 28, 8); c.fill();
    c.fillStyle = ['#e8b98c', '#c68a5f', '#8a5a3c', '#5a3a28'][(rnd() * 4) | 0]; c.beginPath(); c.arc(cx, cy - 4, 7, 0, 7); c.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

/** All terraces as one merged geometry (treads + risers + back walls), uv from world position for the speckle. */
export function standsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const add = (geo: THREE.BufferGeometry, pos: THREE.Vector3, yaw: number, uvAlong: THREE.Vector2) => {
    geo.applyMatrix4(m.compose(pos, q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), one));
    const p = geo.attributes.position as THREE.BufferAttribute, uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) * uvAlong.x + p.getZ(i) * uvAlong.y) * 0.45, p.getY(i) * 0.9 + (p.getX(i) * uvAlong.y - p.getZ(i) * uvAlong.x) * 0.1);
    geo.deleteAttribute('normal'); geo.computeVertexNormals();
    parts.push(geo);
  };
  for (const s of STANDS) {
    const yaw = s.along[0] === 1 ? 0 : Math.PI / 2;
    const len = s.b - s.a, mid = (s.a + s.b) / 2;
    const uvA = new THREE.Vector2(s.along[0], s.along[1]);
    for (let r = 0; r < s.rows; r++) {
      const h = BASE + r * RISE;
      const g = new THREE.BoxGeometry(len, h, PITCH);
      add(g, rowPos(s, r, mid, v).setY(h / 2), yaw, uvA);
    }
    // back wall + a little fascia in front of row 0
    const top = BASE + s.rows * RISE;
    const wall = new THREE.BoxGeometry(len, top + 5, 0.4);
    add(wall, rowPos(s, s.rows, mid, v).setY((top + 5) / 2).addScaledVector(new THREE.Vector3(s.back[0], 0, s.back[1]), -0.2), yaw, uvA);
  }
  const g = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return g;
}
