// Verlet cloth for the goal net: back, two sides and roof as one welded mesh, pinned to the frame.
import * as THREE from 'three';
import { GOAL_HALF, GOAL_H, NET_DEPTH_TOP, NET_DEPTH_FLOOR, BALL_R } from './constants';

export const NET_CELL = 0.2; // texture tile in metres (one diamond mesh = half of that across)
const NX = 30, NY = 20, NZ = 10; // grid cells: width, height, depth
const SLACK = 1.035; // rest lengths are this much longer than the frame distance: the net hangs loose
const GRAV = 2.2; // gentle: the cord is light
const ITER = 6, DAMP = 0.989;

const zBack = (y: number) => -NET_DEPTH_FLOOR + ((NET_DEPTH_FLOOR - NET_DEPTH_TOP) / GOAL_H) * y;

export class NetCloth {
  n = 0;
  p: Float32Array; q: Float32Array; rest: Float32Array; // current, previous, rest positions (x,y,z per node)
  pinned: Uint8Array; nrm: Float32Array; // nrm: outward normal of the patch a node belongs to
  private outside = false; private lastZ = 1;
  cA: Int32Array; cB: Int32Array; cL: Float32Array;
  // render vertices: one per patch grid point (so patches can have their own uv and normals)
  vNode: Int32Array; uv: Float32Array; index: Uint32Array;
  private awake = 1; private prev = new THREE.Vector3(); private hasPrev = false;

  constructor() {
    const keyOf = (x: number, y: number, z: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const map = new Map<string, number>();
    const pos: number[] = [], pin: number[] = [], nrm: number[] = [];
    const vNode: number[] = [], uv: number[] = [], idx: number[] = [];
    const pairs = new Set<string>(), ca: number[] = [], cb: number[] = [];
    const link = (a: number, b: number) => { if (a === b) return; const k = a < b ? `${a}_${b}` : `${b}_${a}`; if (!pairs.has(k)) { pairs.add(k); ca.push(a); cb.push(b); } };
    const node = (x: number, y: number, z: number, pinned: boolean, nn: number[]) => {
      const k = keyOf(x, y, z);
      let i = map.get(k);
      if (i === undefined) { i = pos.length / 3; map.set(k, i); pos.push(x, y, z); pin.push(pinned ? 1 : 0); nrm.push(...nn); }
      else if (pinned) pin[i] = 1;
      return i;
    };
    const patch = (nn: number[], nu: number, nv: number, f: (u: number, v: number) => [number, number, number], tex: (x: number, y: number, z: number) => [number, number]) => {
      const g: number[][] = [], v0 = vNode.length;
      for (let j = 0; j <= nv; j++) {
        g.push([]);
        for (let i = 0; i <= nu; i++) {
          const [x, y, z] = f(i / nu, j / nv);
          const id = node(x, y, z, i === 0 || j === 0 || i === nu || j === nv, nn);
          g[j].push(id);
          vNode.push(id); const [tu, tv] = tex(x, y, z); uv.push(tu / NET_CELL, tv / NET_CELL);
        }
      }
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        if (i < nu) link(g[j][i], g[j][i + 1]);
        if (j < nv) link(g[j][i], g[j + 1][i]);
        if (i < nu && j < nv) {
          link(g[j][i], g[j + 1][i + 1]); link(g[j][i + 1], g[j + 1][i]);
          const a = v0 + j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
        if (i + 2 <= nu) link(g[j][i], g[j][i + 2]); // light bending resistance
        if (j + 2 <= nv) link(g[j][i], g[j + 2][i]);
      }
    };
    const H = GOAL_HALF;
    const sl = (NET_DEPTH_FLOOR - NET_DEPTH_TOP) / GOAL_H, sn = Math.hypot(1, sl);
    patch([0, sl / sn, -1 / sn], NX, NY, (u, v) => { const y = GOAL_H * v; return [-H + 2 * H * u, y, zBack(y)]; }, (x, y) => [x, y]); // back
    for (const sx of [-1, 1]) patch([sx, 0, 0], NZ, NY, (u, v) => { const y = GOAL_H * v; return [sx * H, y, zBack(y) * u]; }, (_x, y, z) => [z, y]); // sides
    patch([0, 1, 0], NX, NZ, (u, v) => [-H + 2 * H * u, GOAL_H, -NET_DEPTH_TOP * v], (x, _y, z) => [x, z]); // roof

    this.n = pos.length / 3;
    this.rest = new Float32Array(pos); this.p = new Float32Array(pos); this.q = new Float32Array(pos);
    this.pinned = new Uint8Array(pin); this.nrm = new Float32Array(nrm);
    this.cA = new Int32Array(ca); this.cB = new Int32Array(cb);
    this.cL = new Float32Array(ca.length);
    for (let c = 0; c < ca.length; c++) {
      const a = ca[c] * 3, b = cb[c] * 3;
      this.cL[c] = Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]) * SLACK;
    }
    this.vNode = new Int32Array(vNode); this.uv = new Float32Array(uv); this.index = new Uint32Array(idx);
    this.reset();
  }

  reset() {
    this.p.set(this.rest); this.q.set(this.rest);
    this.hasPrev = false; this.awake = 1;
    for (let i = 0; i < 160; i++) this.sub(1 / 120, null, null);
    this.q.set(this.p);
  }

  /** Shove nodes near a point (a ball hitting the frame next to the net). */
  kick(x: number, y: number, z: number, speed: number) {
    const r2 = 0.6 * 0.6, s = Math.min(0.02, speed * 0.0012);
    for (let i = 0; i < this.n; i++) {
      if (this.pinned[i]) continue;
      const dx = this.p[i * 3] - x, dy = this.p[i * 3 + 1] - y, dz = this.p[i * 3 + 2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2) this.q[i * 3 + 2] += s * (1 - d2 / r2);
    }
    this.awake = 1;
  }

  /** Advance by dt; the ball (or null) pushes nodes out of its sphere. */
  update(dt: number, ball: { pos: THREE.Vector3; vel: THREE.Vector3 } | null): boolean {
    if (ball) {
      const z = ball.pos.z;
      if (this.lastZ >= 0 && z < 0) this.outside = !(Math.abs(ball.pos.x) < GOAL_HALF && ball.pos.y < GOAL_H);
      else if (z >= 0) this.outside = false;
      this.lastZ = z;
    }
    const near = !!ball && ball.pos.z < 0.6 && ball.pos.z > -2 && Math.abs(ball.pos.x) < 2.2 && ball.pos.y < 3;
    if (near) this.awake = 1;
    if (this.awake <= 0) { this.hasPrev = false; return false; }
    dt = Math.min(dt, 1 / 20);
    const sp = near ? ball!.vel.length() : 0;
    const steps = Math.max(2, Math.min(10, Math.ceil((sp * dt) / 0.07), Math.ceil(dt * 120)));
    const h = dt / steps;
    const cur = near ? ball!.pos : null;
    const from = near && this.hasPrev ? this.prev : cur;
    const b = new THREE.Vector3();
    let kinetic = 0;
    for (let s = 1; s <= steps; s++) {
      if (cur && from) b.lerpVectors(from, cur, s / steps);
      kinetic = this.sub(h, cur ? b : null, cur ? ball!.vel : null);
    }
    if (cur) { this.prev.copy(cur); this.hasPrev = true; } else this.hasPrev = false;
    if (!near) this.awake = kinetic < 1e-9 ? this.awake - dt * 2 : 1;
    return true;
  }

  private sub(h: number, ball: THREE.Vector3 | null, bvel: THREE.Vector3 | null): number {
    const { p, q, pinned, n } = this;
    const g = GRAV * h * h;
    let kin = 0;
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      const k = i * 3;
      for (let c = 0; c < 3; c++) {
        const x = p[k + c], v = (x - q[k + c]) * DAMP;
        q[k + c] = x;
        p[k + c] = x + v - (c === 1 ? g : 0);
        kin += v * v;
      }
    }
    for (let it = 0; it < ITER; it++) {
      const { cA, cB, cL } = this;
      for (let c = 0; c < cA.length; c++) {
        const a = cA[c] * 3, b = cB[c] * 3;
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const diff = (d - cL[c]) / d;
        if (diff <= 0) continue; // cords only pull: the slack lets the net hang loose
        const pa = pinned[cA[c]], pb = pinned[cB[c]];
        const wa = pa ? 0 : pb ? 1 : 0.5, wb = pb ? 0 : pa ? 1 : 0.5;
        p[a] += dx * diff * wa; p[a + 1] += dy * diff * wa; p[a + 2] += dz * diff * wa;
        p[b] -= dx * diff * wb; p[b + 1] -= dy * diff * wb; p[b + 2] -= dz * diff * wb;
      }
      if (ball) this.collide(ball, bvel);
    }
    return kin / n;
  }

  private collide(c: THREE.Vector3, bvel: THREE.Vector3 | null) {
    const { p, q, pinned, nrm, n } = this;
    const R = BALL_R + 0.03, R2 = R * R, sg = this.outside ? -1 : 1;
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      const k = i * 3;
      const dx = p[k] - c.x, dy = p[k + 1] - c.y, dz = p[k + 2] - c.z;
      if (dx * dx + dy * dy + dz * dz >= R2) continue;
      // the ball sits on the inside of the net: the cord always wraps the far (outer) half of the sphere
      const nx = nrm[k] * sg, ny = nrm[k + 1] * sg, nz = nrm[k + 2] * sg;
      const along = dx * nx + dy * ny + dz * nz;
      const px = dx - along * nx, py = dy - along * ny, pz = dz - along * nz;
      const h = Math.sqrt(Math.max(0, R2 - (px * px + py * py + pz * pz)));
      const X = c.x + px + nx * h, Y = c.y + py + ny * h, Z = c.z + pz + nz * h;
      const vx = bvel ? bvel.x * 0.002 : 0, vy = bvel ? bvel.y * 0.002 : 0, vz = bvel ? bvel.z * 0.002 : 0;
      q[k] = X - vx; q[k + 1] = Y - vy; q[k + 2] = Z - vz;
      p[k] = X; p[k + 1] = Y; p[k + 2] = Z;
    }
  }
}
