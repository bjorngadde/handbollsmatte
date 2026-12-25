// Frame-by-frame stick figure of one shot: top row from the shooter's side (x-y), bottom row from the side (z-y).
import * as THREE from 'three';
import type { CharacterRig } from '../../src/three/character/rig';
import { Canvas, type RGB } from './png';
import { bonePos } from './measure';
import { playShot, type Shot, type World } from './world';

const CHAINS: [string[], RGB][] = [
  [['pelvis', 'spine_03', 'neck_01', 'head'], [40, 40, 40]],
  [['spine_03', 'upperarm_r', 'lowerarm_r', 'hand_r', 'middle_01_r'], [200, 40, 40]],
  [['spine_03', 'upperarm_l', 'lowerarm_l', 'hand_l', 'middle_01_l'], [30, 90, 200]],
  [['pelvis', 'thigh_r', 'calf_r', 'foot_r', 'ball_r'], [230, 120, 110]],
  [['pelvis', 'thigh_l', 'calf_l', 'foot_l', 'ball_l'], [110, 160, 230]],
];
const PX = 110, COLS = 8, TILES = 32;

export function strip(w: World, shot: Shot, who: 'keeper' | 'shooter', to = 1.2) {
  const rig: CharacterRig = who === 'keeper' ? w.keeperRig : w.shooterRig;
  const frames: { t: number; chains: THREE.Vector3[][]; ball: THREE.Vector3; label: string }[] = [];
  let t = 0, flick = -1;
  const result = playShot(w, shot, (f) => {
    t += f.dt;
    if (f.g.throwing && flick < 0) flick = t - f.dt;
    if (f.stage === 'idle' || f.stage === 'ready' && t < 2.1) return;
    frames.push({ t, chains: CHAINS.map(([names]) => names.map((n) => bonePos(rig, n))), ball: (f.released && f.releasePos ? f.releasePos : f.g.sim.pos).clone(), label: f.released ? 'RELEASE' : f.contacts ? 'contact' : f.g.phase });
  });
  // keeper: from just before release to `to` s after (playShot ends 0.8 s after the result); shooter: from the flick to 0.6 s after release
  const rel = frames.findIndex((f) => f.label === 'RELEASE');
  const from = who === 'keeper' ? Math.max(0, rel - 1) : frames.findIndex((f) => f.t > flick) - 1;
  const last = rel + Math.round((who === 'keeper' ? to : 0.3) * shot.fps);
  const stride = Math.max(1, Math.ceil((last - from) / TILES));
  const pick = frames.map((_, i) => i).filter((i) => i >= from && i <= last && ((i - rel) % stride === 0));
  const tw = who === 'keeper' ? Math.round(3.6 * PX) : Math.round(2.4 * PX), th = Math.round(2.7 * PX);
  const rows = Math.ceil(pick.length / COLS), c = new Canvas(tw * COLS, th * 2 * rows);
  pick.forEach((fi, k) => {
    const f = frames[fi];
    for (const view of [0, 1]) {
      const ox = (k % COLS) * tw, oy = (Math.floor(k / COLS) * 2 + view) * th;
      const hips = f.chains[0][0];
      // front: as the player sees it (+x right). side: goal to the left.
      const sx = (p: THREE.Vector3) => ox + tw / 2 + PX * (view === 0 ? p.x - (who === 'keeper' ? 0 : hips.x) : p.z - (who === 'keeper' ? 0.9 : hips.z));
      const sy = (p: THREE.Vector3) => oy + th - 14 - PX * p.y;
      const seg = (a: THREE.Vector3, b: THREE.Vector3, col: RGB, r = 1.6) => { if (Math.abs(sx(a) - ox - tw / 2) < tw / 2 && Math.abs(sx(b) - ox - tw / 2) < tw / 2) c.line(sx(a), sy(a), sx(b), sy(b), r, col); };
      const P = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
      c.line(ox, oy + th - 14, ox + tw - 1, oy + th - 14, 0.6, [150, 150, 150]);
      c.line(ox, oy, ox, oy + th - 1, 0.6, view ? [200, 200, 200] : [100, 100, 100]);
      if (who === 'keeper' && view === 0) { seg(P(-1.5, 0, 0), P(-1.5, 2, 0), [190, 150, 150]); seg(P(1.5, 0, 0), P(1.5, 2, 0), [190, 150, 150]); seg(P(-1.5, 2, 0), P(1.5, 2, 0), [190, 150, 150]); }
      CHAINS.forEach(([, col], n) => f.chains[n].slice(1).forEach((p, i) => seg(f.chains[n][i], p, col)));
      c.dot(sx(f.chains[0][3]), sy(f.chains[0][3]) - 0.08 * PX, 0.11 * PX, [90, 90, 90]);
      if (Math.abs(sx(f.ball) - ox - tw / 2) < tw / 2 && sy(f.ball) > oy) c.dot(sx(f.ball), sy(f.ball), 0.095 * PX, f.label === 'RELEASE' ? [20, 170, 60] : f.label === 'contact' ? [200, 0, 200] : [240, 150, 0]);
      // progress ticks: one mark per tile index, so tiles can be counted
      for (let i = 0; i <= k % COLS; i++) c.dot(ox + 8 + i * 7, oy + 8, 2, [0, 0, 0]);
    }
  });
  return { png: c.png(), result, legend: pick.map((i, k) => `${k}:${((frames[i].t - frames[rel].t) * 1000).toFixed(0)}ms ${frames[i].label}`).join(' | ') };
}
