// Measures every clip in src/assets/anim/clips.glb (FK, 30 fps). Usage: node tools/anim/analyze_clips.mjs [clip ...]
// Axes: x = character's left, y = up, z = forward. Positions are metres, relative to the pelvis' floor point at frame 0.
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

globalThis.self = globalThis;
const root = new URL('../../src/assets/anim/', import.meta.url);
const buf = fs.readFileSync(new URL('clips.glb', root));
const man = JSON.parse(fs.readFileSync(new URL('clips.json', root)));
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const gltf = await new Promise((ok, no) => loader.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '', ok, no));
const NAMES = ['pelvis', 'head', 'spine_03', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'hand_l', 'hand_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r'];
const bones = Object.fromEntries(NAMES.map((n) => [n, gltf.scene.getObjectByName(n)]));
const only = process.argv.slice(2);
const f2 = (v) => +v.toFixed(2);
const vec = (v) => `(${f2(v.x)},${f2(v.y)},${f2(v.z)})`;
const mixer = new THREE.AnimationMixer(gltf.scene);

for (const clip of gltf.animations) {
  const info = man[clip.name]; if (!info || (only.length && !only.includes(clip.name))) continue;
  mixer.stopAllAction(); const a = mixer.clipAction(clip); a.setLoop(THREE.LoopOnce); a.clampWhenFinished = true; a.play();
  const n = Math.round(clip.duration * 30) + 1, P = {};
  for (const k of NAMES) P[k] = [];
  for (let f = 0; f < n; f++) {
    mixer.setTime(Math.min(f / 30, clip.duration - 1e-4)); gltf.scene.updateMatrixWorld(true);
    for (const k of NAMES) P[k].push(bones[k].getWorldPosition(new THREE.Vector3()));
  }
  const glitch = [];
  for (const k of NAMES) {
    const raw = P[k], med = (i, ax) => [raw[i - 1][ax], raw[i][ax], raw[i + 1][ax]].sort((a, b) => a - b)[1];
    P[k] = raw.map((v, i) => (i === 0 || i === n - 1 ? v.clone() : new THREE.Vector3(med(i, 'x'), med(i, 'y'), med(i, 'z'))));
    const bad = raw.filter((v, i) => v.distanceTo(P[k][i]) > 0.12).length; if (bad) glitch.push(`${k}:${bad}`);
  }
  const o = P.pelvis[0].clone().setY(0); for (const k of NAMES) P[k].forEach((v) => v.sub(o));
  const vel = (k, f) => P[k][Math.min(n - 1, f + 1)].distanceTo(P[k][Math.max(0, f - 1)]) * 30 / (Math.min(n - 1, f + 1) - Math.max(0, f - 1));
  const peak = (k, a = 0, b = n - 1) => { let bf = a, bv = 0; for (let f = a; f <= b; f++) { const v = vel(k, f); if (v > bv) { bv = v; bf = f; } } return { v: bv, f: bf }; };
  const floor = Math.min(...P.foot_l.map((v) => v.y), ...P.foot_r.map((v) => v.y));
  const down = (k, f) => P[k.replace('foot', 'ball')][f].y < 0.09 || P[k][f].y < floor + 0.06;
  const runs = (pred) => { const r = []; let s = -1; for (let f = 0; f <= n; f++) { if (f < n && pred(f)) { if (s < 0) s = f; } else if (s >= 0) { r.push([s, f - 1]); s = -1; } } return r; };
  const air = runs((f) => !down('foot_l', f) && !down('foot_r', f)).filter((r) => r[1] - r[0] >= 2);
  const t = (f) => f2(f / 30);
  let c = info.contact ?? (info.category === 'throw' ? (peak('hand_r').v > peak('hand_l').v ? peak('hand_r').f : peak('hand_l').f) : undefined);
  const pe = P.pelvis, ys = pe.map((v) => v.y);
  console.log(`\n== ${clip.name} [${info.category}] ${t(n - 1)}s  ${info.source}`);
  const sole = (f) => Math.min(P.ball_l[f].y, P.ball_r[f].y), mid = Math.floor(n / 2);
  console.log(`  toe height first/mid/last ${f2(sole(0))}/${f2(sole(mid))}/${f2(sole(n - 1))}` + (glitch.length ? `  glitch frames ${glitch.join(' ')}` : ''));
  if (process.env.DETAIL) {
    for (let f = 0; f < n; f += +process.env.DETAIL) {
      const d = (a, b) => P[a][f].clone().sub(P[b][f]), yaw = (a, b) => Math.round(Math.atan2(-d(a, b).z, d(a, b).x) * 180 / Math.PI);
      console.log(`  ${t(f)} pel${vec(pe[f])} v${f2(vel('pelvis', f))} hipYaw ${yaw('thigh_l', 'thigh_r')} shYaw ${yaw('upperarm_l', 'upperarm_r')} | elbR${vec(P.lowerarm_r[f])} hR${vec(P.hand_r[f])} v${f2(vel('hand_r', f))} hL${vec(P.hand_l[f])} v${f2(vel('hand_l', f))} | fL${vec(P.foot_l[f])} fR${vec(P.foot_r[f])} head${vec(P.head[f])}`);
    }
    continue;
  }
  console.log(`  pelvis start ${vec(pe[0])} end ${vec(pe[n - 1])} y ${f2(Math.min(...ys))}..${f2(Math.max(...ys))} maxX ${f2(Math.max(...pe.map((v) => Math.abs(v.x))))} maxZ ${f2(Math.max(...pe.map((v) => Math.abs(v.z))))}`);
  console.log('  peak speed m/s@s: ' + ['pelvis', 'hand_l', 'hand_r', 'foot_l', 'foot_r'].map((k) => { const p = peak(k); return `${k} ${f2(p.v)}@${t(p.f)}`; }).join('  '));
  console.log(`  airborne ${air.map((r) => `${t(r[0])}-${t(r[1] + 1)}`).join(',') || '-'}  plantL ${runs((f) => down('foot_l', f) && vel('foot_l', f) < 0.3).map((r) => `${t(r[0])}-${t(r[1])}`).join(',') || '-'}  plantR ${runs((f) => down('foot_r', f) && vel('foot_r', f) < 0.3).map((r) => `${t(r[0])}-${t(r[1])}`).join(',') || '-'}`);
  if (c !== undefined && info.category !== 'fall' && info.category !== 'land') {
    c = Math.min(c, n - 1);
    const rel = (k) => P[k][c].clone().sub(P.spine_03[c]);
    console.log(`  contact ${t(c)}s: handL ${vec(P.hand_l[c])} handR ${vec(P.hand_r[c])} | from chest L ${vec(rel('hand_l'))} R ${vec(rel('hand_r'))} | pelvis ${vec(pe[c])} head.y ${f2(P.head[c].y)}`);
  }
  if (info.category === 'save' || info.category === 'step' || info.category === 'throw') {
    const onset = (k, th) => { for (let f = 0; f < n; f++) if (vel(k, f) > th) return t(f); return '-'; };
    console.log(`  onset (s): pelvis>0.3 ${onset('pelvis', 0.3)} handL>0.8 ${onset('hand_l', 0.8)} handR>0.8 ${onset('hand_r', 0.8)} footL>0.8 ${onset('foot_l', 0.8)} footR>0.8 ${onset('foot_r', 0.8)}`);
    const every = Math.max(1, Math.round(n / 12));
    const row = [];
    for (let f = 0; f < n; f += every) row.push(`${t(f)}:p${vec(pe[f])}v${f2(vel('pelvis', f))} L${vec(P.hand_l[f])} R${vec(P.hand_r[f])}v${f2(vel('hand_r', f))}`);
    console.log('  ' + row.join('\n  '));
  }
}
