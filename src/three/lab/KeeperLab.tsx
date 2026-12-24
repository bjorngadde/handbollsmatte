import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import { Keeper, type KeeperHandle } from '../keeper/Keeper';
import { KEEPERS, kitFor, type KeeperId } from '../../keepers';
import type { KeeperFrame, Mood, ShotPrediction } from '../types';
import type { Level } from '../../questions';
import { FX, setFx } from '../keeper/fx';
import { motionMetrics, type MetricRun } from './motionMetrics';
import { libraryFromJson, setClipLibrary, type PlayOpts } from '../character/clips';
import { loadAnna } from '../keeper/anna';
import { BALL_R, BALL_READY, CAM_HOME, GOAL_H, GOAL_HALF, GRAVITY, KEEPER_HOME, POST } from '../constants';

// ?stopgap: BVH-retargeted clips served by the test harness (until clips.glb ships)
if (new URLSearchParams(location.search).has('stopgap')) setClipLibrary(Promise.all([loadAnna(), fetch('/__stopgap/clips.json').then((r) => r.json())]).then(([g, j]) => libraryFromJson(g.scene, j)));

type Ev = { kind: 'shot'; x: number; y: number; speed: number } | { kind: 'mood'; m: Mood } | null;
const VIEWS: Record<string, [number[], number[], number?]> = {
  home: [[0, 1.55, 9.4], [0, 0.95, 0]],
  close: [[0.3, 1.72, 2.7], [0, 1.62, 0.6], 36],
  face: [[0.25, 1.68, 1.7], [0, 1.66, 0.6], 28],
  body: [[1.8, 1.2, 4.6], [0, 0.95, 0.6], 38],
  side: [[5, 1.1, 0.9], [0, 0.95, 0.6]],
  front: [[0, 1.2, 4.2], [0, 0.95, 0.6]],
  high: [[0, 4.2, 5.5], [0, 0.5, 0.6]],
  back: [[0, 1.6, -2.4], [0, 1.0, 0.6], 40],
};

const sim = {
  level: 'medel' as Level, goals: 0, mood: 'idle' as Mood, kit: 'klassisk' as KeeperId,
  ev: null as Ev, paused: false, t: 0, evT: 0,
  ball: { phase: 'ready' as 'ready' | 'flying' | 'done', pos: new THREE.Vector3().copy(BALL_READY), vel: new THREE.Vector3() },
  aim: null as THREE.Vector3 | null, moodUntil: 0, result: '' as string, autoMood: true, stats: { saves: 0, shots: 0 },
  variant: null as number | null, big: false, touchedOnce: false, floorBounces: 0, trail: [] as THREE.Vector3[],
};

function predict(pos: THREE.Vector3, vel: THREE.Vector3): ShotPrediction {
  const p = pos.clone(), v = vel.clone(), path: THREE.Vector3[] = [], dt = 1 / 60;
  let cross: THREE.Vector3 | null = null, tc = 0, bounces = 0;
  for (let i = 0; i < 240; i++) {
    path.push(p.clone());
    if (!cross && p.z <= KEEPER_HOME.z) { cross = p.clone(); tc = i * dt; }
    v.y -= GRAVITY * dt; p.addScaledVector(v, dt);
    if (p.y < BALL_R) { p.y = BALL_R; v.y *= -0.6; bounces++; }
    if (p.z < -0.2 || bounces > 2) break;
  }
  cross ??= p.clone();
  // at the goal plane
  let at0 = path.find((q) => q.z <= 0) ?? path[path.length - 1];
  const onTarget = Math.abs(at0.x) < GOAL_HALF - 0.05 && at0.y > 0.05 && at0.y < GOAL_H;
  return { cross, t: tc, onTarget, speed: vel.length(), path };
}

const cap = new THREE.Vector3(), ab = new THREE.Vector3(), ap = new THREE.Vector3(), cl = new THREE.Vector3();
function ballStep(dt: number, api: KeeperHandle) {
  const b = sim.ball;
  if (b.phase !== 'flying') return;
  const n = 4, h = dt / n;
  for (let s = 0; s < n; s++) {
    b.vel.y -= GRAVITY * h; b.pos.addScaledVector(b.vel, h);
    if (b.pos.y < BALL_R && b.vel.y < 0) { b.pos.y = BALL_R; b.vel.y *= -0.62; b.vel.x *= 0.95; b.vel.z *= 0.95; sim.floorBounces++; }
    for (const c of api.colliders()) {
      ab.subVectors(c.b, c.a); const l2 = ab.lengthSq();
      ap.subVectors(b.pos, c.a); const t = l2 > 1e-9 ? THREE.MathUtils.clamp(ap.dot(ab) / l2, 0, 1) : 0;
      cl.copy(c.a).addScaledVector(ab, t);
      const d = b.pos.distanceTo(cl), R = c.r + BALL_R;
      if (d < R) {
        cap.subVectors(b.pos, cl).normalize();
        b.pos.copy(cl).addScaledVector(cap, R);
        const rel = b.vel.clone().sub(c.vel ?? new THREE.Vector3()).dot(cap);
        if (rel < 0) { b.vel.addScaledVector(cap, -(1 + 0.45) * rel); }
        if (!sim.touchedOnce) { sim.touchedOnce = true; (sim as any).touchPart = c.part; (sim as any).touchAt = b.pos.clone(); api.touched({ point: b.pos.clone(), part: c.part }); sim.result = 'save'; }
      }
    }
    // posts / bar
    const px = GOAL_HALF + POST / 2;
    for (const sx of [-1, 1]) if (b.pos.z < POST / 2 + BALL_R && b.pos.z > -POST / 2 - BALL_R && Math.abs(b.pos.x - sx * px) < POST / 2 + BALL_R && b.pos.y < GOAL_H + POST) { b.vel.x *= -0.6; b.pos.x = sx * (px + (POST / 2 + BALL_R) * 1.001); }
    if (b.pos.z < 0 && b.pos.z > -0.3 && !sim.result) {
      const inMouth = Math.abs(b.pos.x) < GOAL_HALF && b.pos.y > 0 && b.pos.y < GOAL_H;
      sim.result = inMouth ? 'goal' : 'miss'; api.outcome(sim.result as 'goal'); sim.stats.shots++;
      if (inMouth) { if (sim.autoMood) { sim.mood = 'sad'; sim.moodUntil = sim.t + 2.2; } }
    }
    if (b.pos.z < -1.3 && b.vel.z < 0) { b.vel.z *= -0.15; }
  }
  if (sim.result === 'save' && sim.autoMood && sim.mood === 'idle' && sim.t > sim.evT + 0.9) { sim.mood = 'cheer'; sim.moodUntil = sim.t + 2.2; api.outcome('save'); sim.stats.saves++; sim.stats.shots++; }
  if (b.pos.z > 9 && b.vel.z > 0) b.phase = 'done';
  if (b.pos.z < -1.2 && Math.abs(b.vel.length()) < 0.3) b.phase = 'done';
}

function fire(x: number, y: number, speed: number, api: KeeperHandle) {
  const b = sim.ball; b.pos.copy(BALL_READY); b.phase = 'flying'; sim.touchedOnce = false; sim.result = ''; sim.floorBounces = 0;
  const dx = x - b.pos.x, dz = -b.pos.z, d = Math.hypot(dx, dz), t = d / speed;
  b.vel.set(dx / t, (y - b.pos.y + 0.5 * GRAVITY * t * t) / t, dz / t);
  sim.evT = sim.t;
  api.shot(predict(b.pos, b.vel));
}

function frameFor(): KeeperFrame {
  const b = sim.ball;
  return { level: sim.level, goals: sim.goals, mood: sim.mood, ball: b.phase === 'done' ? { phase: 'done', pos: b.pos, vel: b.vel } : { phase: b.phase === 'flying' ? 'flying' : 'ready', pos: b.pos, vel: b.vel }, aim: sim.aim, time: sim.t };
}

function Scene({ setKit }: { setKit: (k: KeeperId) => void }) {
  const api = useRef<KeeperHandle>(null);
  const [kitId, setKitId] = useState<KeeperId>('klassisk');
  const { camera } = useThree();
  const ballMesh = useRef<THREE.Mesh>(null);
  const kit = useMemo(() => kitFor(kitId), [kitId]);
  const view = useRef('home');
  const setView = (name: string, custom?: [number[], number[], number?]) => {
    const [p, l, fov] = custom ?? VIEWS[name] ?? VIEWS.home; view.current = name;
    camera.position.set(p[0], p[1], p[2]); camera.lookAt(l[0], l[1], l[2]);
    (camera as THREE.PerspectiveCamera).fov = fov ?? 40; camera.updateProjectionMatrix();
  };
  useEffect(() => { setView(new URLSearchParams(location.search).get('view') ?? 'home'); }, []); // eslint-disable-line

  const reset = () => { api.current!.reset(); if (sim.variant !== null) { const br = api.current!.brain(); br.lockVar = true; br.moodVar = sim.variant; br.moodBig = sim.big; } sim.t = 0; sim.mood = 'idle'; sim.moodUntil = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.aim = null; };
  const step = (dt: number) => {
    sim.t += dt;
    if (sim.mood !== 'idle' && sim.moodUntil > 0 && sim.t > sim.moodUntil) { sim.mood = 'idle'; sim.moodUntil = 0; if (sim.result === 'save') sim.result = 'saved'; }
    ballStep(dt, api.current!);
    api.current!.update(dt, frameFor());
  };
  useFrame((_, dt) => {
    if (!sim.paused) step(Math.min(dt, 1 / 20));
    const m = ballMesh.current; if (m) { m.visible = sim.ball.phase !== 'done'; m.position.copy(sim.ball.pos); }
  });

  useEffect(() => {
    const A = () => api.current!;
    const run = (ev: Ev, t: number) => {
      reset(); sim.ev = ev; const dt = 1 / 60;
      if (ev?.kind === 'mood') { sim.mood = ev.m; }
      if (ev?.kind === 'shot') fire(ev.x, ev.y, ev.speed, A());
      for (let s = 0; s < Math.round(t / dt); s++) step(dt);
      (window as any).__post?.();
    };
    (window as any).__lab = {
      sim,
      shoot: (x: number, y: number, speed = 12) => { sim.paused = false; sim.ev = { kind: 'shot', x, y, speed }; fire(x, y, speed, A()); },
      mood: (m: Mood, secs = 0) => { sim.paused = false; sim.mood = m; sim.moodUntil = secs ? sim.t + secs : 0; sim.ev = { kind: 'mood', m }; },
      kit: (k: KeeperId) => { setKitId(k); setKit(k); },
      level: (l: Level) => { sim.level = l; }, goals: (n: number) => { sim.goals = n; },
      view: (v: string) => setView(v), cam: (p: number[], l: number[], fov?: number) => setView('custom', [p, l, fov]),
      variant: (v: number | null, big = false) => { sim.variant = v; sim.big = big; const br = A().brain(); br.lockVar = v !== null; if (v !== null) { br.moodVar = v; br.moodBig = big; } },
      pause: (p: boolean) => { sim.paused = p; },
      aim: (x: number | null, y = 1) => { sim.aim = x === null ? null : new THREE.Vector3(x, y, 0); },
      /** deterministically replay the last shot / mood from t=0 to t and pose him there */
      scrub: (t: number) => { sim.paused = true; run(sim.ev, t); },
      idle: (t: number) => { sim.paused = true; run(null, t); },
      auto: (a: boolean) => { sim.autoMood = a; },
      ctl: () => api.current,
      clipInfo: () => [...A().clips()!.lib.clips.values()].filter((c) => !c.name.endsWith('~m')).map((c) => [c.name, c.dur.toFixed(2), c.info.contact, c.lieStart, c.lieEnd, c.h0.toFixed(2), c.hEnd.toFixed(2), c.dContact.x.toFixed(2), c.dContact.z.toFixed(2), c.dEnd.x.toFixed(2), c.dEnd.z.toFixed(2), c.yawStart.toFixed(2), c.yawEnd.toFixed(2)].join(' ')),
      clipNames: () => (A().clips() ? [...A().clips()!.lib.clips.keys()] : []),
      /** pose the raw clip (all groups) at clip time t, in place */
      clipAt: (name: string, t: number, o: PlayOpts = {}) => { sim.paused = true; const L = A().clips()!; L.anchor.x = 0; L.anchor.z = KEEPER_HOME.z; L.anchor.yaw = 0; L.play(name, { snap: true, blend: 0, hold: true, from: t, rate: 0, ...o }); A().update(1 / 60, frameFor()); },

      fx: (o: boolean | Partial<typeof FX>) => { setFx(o); return { ...FX }; },
      /** dev: scrub a scenario at 60 Hz and report max angular velocity per bone + foot slide while planted */
      /** dev: save-rate sweep with the real rig + clips (like reach.test.ts, but through bones/colliders): random shots at 12 m/s */
      sweep: (level: Level, N = 100, seed0 = 1, clipsOn = true) => {
        sim.autoMood = false; sim.paused = true; sim.level = level; sim.goals = 0; const st = { n: 0, s: 0, cn: 0, cs: 0, nn: 0, ns: 0 }; const types: Record<string, number[]> = {};
        let r = seed0 * 7919; const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296; };
        setFx({ clips: clipsOn });
        for (let i = 0; i < N; i++) {
          const x = (rnd() * 2 - 1) * (GOAL_HALF - 0.05), y = 0.1 + rnd() * (GOAL_H - 0.2);
          A().reset(i + 1); sim.t = 0; sim.mood = 'idle'; sim.moodUntil = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.aim = null; sim.touchedOnce = false;
          for (let k = 0; k < 40; k++) step(1 / 60);
          fire(x, y, 12, A()); const nm = () => A().clipDir()?.saveName || 'proc';
          for (let k = 0; k < 80 && !sim.touchedOnce && sim.result !== 'goal' && sim.result !== 'miss'; k++) step(1 / 60);
          const ok = sim.touchedOnce; st.n++; if (ok) st.s++;
          if (GOAL_HALF - Math.abs(x) < 0.4) { st.cn++; if (ok) st.cs++; }
          if (Math.abs(x) < 0.5) { st.nn++; if (ok) st.ns++; }
          if (ok && GOAL_HALF - Math.abs(x) < 0.4) (types['_corner'] as any as string[] ?? ((types['_corner'] as any) = [])).push(`${x.toFixed(2)},${y.toFixed(2)} ${(sim as any).touchPart} P=${A().brain().plan?.P.x.toFixed(2)},${A().brain().plan?.P.y.toFixed(2)} ${nm()} bx=${A().brain().x.toFixed(2)}`);
          const k = nm(); (types[k] ??= [0, 0, 0, 0])[0]++; { const mi = A().clipDir()?.miss ?? -1; if (mi >= 0) { types[k][2] += mi; types[k][3]++; } } if (ok) types[k][1]++;
        }
        sim.autoMood = true; setFx({ clips: true }); reset();
        return { level, ...st, rate: +(st.s / st.n * 100).toFixed(0), corners: +(st.cs / Math.max(1, st.cn) * 100).toFixed(0), near: +(st.ns / Math.max(1, st.nn) * 100).toFixed(0), types };
      },
      missDump: (level: Level, shots: number[][]) => {
        sim.autoMood = false; sim.paused = true; sim.level = level; const out: string[] = [];
        for (const [x, y] of shots) { A().reset(40); sim.t = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.touchedOnce = false; for (let i = 0; i < 40; i++) step(1 / 60); fire(x, y, 12, A()); for (let i = 0; i < 80 && !sim.touchedOnce && !sim.result; i++) step(1 / 60); const d = A().clipDir()!; out.push(`${x},${y} ${sim.touchedOnce ? 'SAVE' : 'miss'} ${d.saveName} d=${d.miss.toFixed(2)} ${d.missV}`); }
        sim.autoMood = true; reset(); return out;
      },
      /** dev: near-body shots that were not saved: closest approach (gap to the nearest collider surface), when, and which clip */
      nearMiss: (level: Level, N = 80) => {
        sim.autoMood = false; sim.paused = true; sim.level = level; let r = 4242; const rnd = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296; }; const out: string[] = []; let saves = 0, n = 0;
        const cl = new THREE.Vector3(), ab2 = new THREE.Vector3(), ap2 = new THREE.Vector3();
        for (let i = 0; i < N; i++) {
          const x = (rnd() * 2 - 1) * 0.5, y = 0.1 + rnd() * (GOAL_H - 0.2);
          A().reset(i + 1); sim.t = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.touchedOnce = false;
          for (let k = 0; k < 40; k++) step(1 / 60); fire(x, y, 12, A());
          let gap = 9, gapT = 0, part = '';
          for (let k = 0; k < 80 && !sim.touchedOnce && !sim.result; k++) { step(1 / 60); for (const c of A().colliders()) { ab2.subVectors(c.b, c.a); const l2 = ab2.lengthSq(); ap2.subVectors(sim.ball.pos, c.a); cl.copy(c.a).addScaledVector(ab2, l2 > 1e-9 ? THREE.MathUtils.clamp(ap2.dot(ab2) / l2, 0, 1) : 0); const g = sim.ball.pos.distanceTo(cl) - c.r - BALL_R; if (g < gap) { gap = g; gapT = k / 60; part = c.part; } } }
          n++; if (sim.touchedOnce) { saves++; continue; }
          const b = A().brain(), pl = b.plan, d = A().clipDir()!;
          out.push(`${x.toFixed(2)},${y.toFixed(2)} ${d.saveName || 'proc'} type=${pl?.type} gap=${gap.toFixed(2)}@${gapT.toFixed(2)}(${part}) tC=${pl?.tC.toFixed(2)} P=${pl?.P.x.toFixed(2)},${pl?.P.y.toFixed(2)} aim=${d.miss.toFixed(2)} ${pl ? '' : 'NOPLAN'}`);
        }
        sim.autoMood = true; reset(); return [`saves ${saves}/${n}`, ...out];
      },
      /** dev: x / stage of the keeper while the aim moves */
      shuffleTrace: () => { sim.autoMood = false; sim.paused = true; reset(); const out: string[] = []; for (let i = 0; i < 7 * 60; i++) { const t = i / 60; sim.aim = t < 0.5 ? null : t < 2 ? new THREE.Vector3(1.6, 1, 0) : t < 3.5 ? new THREE.Vector3(-1.4, 1, 0) : t < 5 ? new THREE.Vector3(0.5, 1, 0) : null; step(1 / 60); if (i % 12 === 0) out.push(`${t.toFixed(1)} x=${A().brain().x.toFixed(2)} tx=${A().brain().tx.toFixed(2)} ${A().clipDir()?.stageName}`); } sim.aim = null; sim.autoMood = true; reset(); return out; },
      /** dev: what is left of a reaction N seconds after a save / goal, over several seeds (arm channels vs the ready stance) */
      afterCheck: async (x: number, y: number, seeds = 12) => {
        const P = await import('../keeper/poses'); const out: string[] = []; sim.paused = true;
        for (let sd = 1; sd <= seeds; sd++) {
          A().reset(sd); sim.t = 0; sim.mood = 'idle'; sim.moodUntil = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.aim = null; sim.touchedOnce = false; sim.autoMood = true;
          for (let k = 0; k < 40; k++) step(1 / 60); fire(x, y, 12, A()); const row: string[] = [];
          let seen = false; for (let k = 0; k < 60 * 12; k++) { step(1 / 60); if (sim.mood !== 'idle') seen = true; else if (seen) sim.autoMood = false; if (k % 30 === 29 && k > 60) { const b = A().brain(), L = A().clips()!; let e = 0; for (let j = 13; j < 25; j++) e += Math.abs(b.out[j] - P.READY[j]); row.push(`${e.toFixed(1)}${L.cur ? '*' + L.cur.name.slice(0, 6) : ''}${b.moodCur !== 'idle' ? '!' + b.moodCur : ''}${b.fid.k >= 0 ? 'f' + b.fid.k : ''}`); } }
          out.push(`seed ${sd} (${sim.result}) ` + row.join(' '));
        }
        sim.autoMood = true; reset(); return out;
      },
      /** dev: save grid (rows y, columns x), 3 seeds each: digits = saves; plus the clip chosen */
      grid: (level: Level, clipsOn = true, xs = [-1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2], ys = [1.9, 1.4, 1.0, 0.6, 0.2], seeds = 3) => {
        sim.autoMood = false; sim.paused = true; sim.level = level; setFx({ clips: clipsOn }); const rows: string[] = [];
        for (const y of ys) { const cells: string[] = [];
          for (const x of xs) { let n = 0, nm = '';
            for (let k = 0; k < seeds; k++) { A().reset(40 + k); sim.t = 0; sim.mood = 'idle'; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.aim = null; sim.touchedOnce = false;
              for (let i = 0; i < 40; i++) step(1 / 60); fire(x, y, 12, A()); for (let i = 0; i < 80 && !sim.touchedOnce && !sim.result; i++) step(1 / 60); if (sim.touchedOnce) n++; if (k === 0) nm = (A().clipDir()?.saveName || 'proc').replace('save_', '').slice(0, 9); }
            cells.push(`${n}:${nm}`.padEnd(13)); }
          rows.push(`y=${y} ` + cells.join(' ')); }
        sim.autoMood = true; setFx({ clips: true }); reset(); return rows;
      },
      /** dev: per-frame foot jumps (> 4 cm) of a shot scenario, with the clip director's stage */
      feetTrace: (x: number, y: number, T = 6.5) => {
        sim.autoMood = false; sim.paused = true; reset(); const rig = A().rig()!, v = new THREE.Vector3(), out: string[] = [], prev = [new THREE.Vector3(), new THREE.Vector3()];
        for (let i = 0; i < 60; i++) step(1 / 60);
        sim.ev = { kind: 'shot', x, y, speed: 12 }; fire(x, y, 12, A());
        for (let i = 0; i < Math.round(T * 60); i++) {
          step(1 / 60); const d = A().clipDir(), L = A().clips();
          ['foot_l', 'foot_r'].forEach((n, k) => { rig.bone(n).getWorldPosition(v); const j = v.distanceTo(prev[k]); if (i > 0 && j > 0.04) out.push(`${i}:${n}:${(j * 100).toFixed(0)}cm stage=${d?.stageName} ph=${A().brain().phase} lock=${L?.footLocked(k)}`); prev[k].copy(v); });
        }
        sim.autoMood = true; reset(); return out;
      },
      metrics: (names?: string[]) => {
        const SC: Record<string, [Ev, number]> = {
          save1: [{ kind: 'shot', x: 0.15, y: 1.3, speed: 12 }, 3.4], save2: [{ kind: 'shot', x: 0, y: 0.3, speed: 12 }, 3.4], save3: [{ kind: 'shot', x: -0.8, y: 1.0, speed: 12 }, 3.4], save4: [{ kind: 'shot', x: 1.3, y: 1.9, speed: 12 }, 3.4],
          dive: [{ kind: 'shot', x: 1.3, y: 0.2, speed: 12 }, 3.4], diveLow: [{ kind: 'shot', x: 1.3, y: 0.3, speed: 12 }, 6.5], diveHi: [{ kind: 'shot', x: -1.4, y: 1.6, speed: 12 }, 6.5], diveLowL: [{ kind: 'shot', x: -1.3, y: 0.25, speed: 12 }, 6.5], laugh: [{ kind: 'mood', m: 'laugh' }, 3], cheer: [{ kind: 'mood', m: 'cheer' }, 3], sad: [{ kind: 'mood', m: 'sad' }, 3], tease: [{ kind: 'mood', m: 'tease' }, 3], idle: [null, 8], shuffle: [null, 7],
        };
        const out: Record<string, MetricRun> = {}; sim.autoMood = false; sim.paused = true;
        for (const n of names ?? Object.keys(SC)) {
          const [ev, T] = SC[n]; const m = motionMetrics(A().rig()!, () => A().brain(), 50, (i) => !!A().clips()?.footLocked(i), () => !!A().clips()?.cur);
          reset(); for (let i = 0; i < 60; i++) { step(1 / 60); m.sample(1 / 60, false); } // settle (not measured)
          m.reset(); sim.ev = ev; if (ev?.kind === 'mood') sim.mood = ev.m; if (ev?.kind === 'shot') fire(ev.x, ev.y, ev.speed, A());
          for (let i = 0; i < Math.round(T * 60); i++) { if (n === 'shuffle') { const t = i / 60; sim.aim = t < 0.5 ? null : t < 2 ? new THREE.Vector3(1.6, 1, 0) : t < 3.5 ? new THREE.Vector3(-1.4, 1, 0) : t < 5 ? new THREE.Vector3(0.5, 1, 0) : null; } step(1 / 60); m.sample(1 / 60, true); }
          sim.aim = null;
          out[n] = m.result();
        }
        sim.autoMood = true; reset();
        return out;
      },
    };
    return () => { delete (window as any).__lab; };
  }, []); // eslint-disable-line

  return (
    <>
      <Stage />
      <Floor />
      <GoalFrame />
      <Keeper ref={api} kit={kit} />
      <mesh ref={ballMesh} castShadow><sphereGeometry args={[BALL_R, 24, 16]} /><meshStandardMaterial color="#ffd23f" roughness={0.5} /></mesh>
    </>
  );
}

function Floor() {
  const shape = useMemo(() => {
    const s = new THREE.Shape(); const R = 6, h = GOAL_HALF;
    s.moveTo(-h - R, 0); s.absarc(-h, 0, R, Math.PI, Math.PI / 2, true); s.lineTo(h, R); s.absarc(h, 0, R, Math.PI / 2, 0, true); s.lineTo(-h - R, 0);
    return s;
  }, []);
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} receiveShadow><planeGeometry args={[40, 40]} /><meshPhysicalMaterial color="#2a6db3" roughness={0.35} clearcoat={0.5} clearcoatRoughness={0.3} /></mesh>
      <mesh rotation-x={Math.PI / 2} position={[0, 0.002, 0]} receiveShadow><shapeGeometry args={[shape]} /><meshPhysicalMaterial color="#f29a3f" roughness={0.4} clearcoat={0.4} side={THREE.DoubleSide} /></mesh>
    </group>
  );
}
function GoalFrame() {
  const px = GOAL_HALF + POST / 2;
  return (
    <group>
      {[-1, 1].map((s) => <mesh key={s} position={[s * px, GOAL_H / 2, 0]} castShadow><boxGeometry args={[POST, GOAL_H, POST]} /><meshStandardMaterial color="#e63946" roughness={0.4} /></mesh>)}
      <mesh position={[0, GOAL_H + POST / 2, 0]} castShadow><boxGeometry args={[GOAL_HALF * 2 + POST * 2, POST, POST]} /><meshStandardMaterial color="#e63946" roughness={0.4} /></mesh>
      <mesh position={[0, GOAL_H / 2, -0.9]}><boxGeometry args={[GOAL_HALF * 2, GOAL_H, 0.02]} /><meshStandardMaterial color="#10203a" roughness={1} /></mesh>
    </group>
  );
}

export default function KeeperLab() {
  const [kit, setKit] = useState<KeeperId>('klassisk');
  const ui = new URLSearchParams(location.search).get('ui') !== '0';
  const w = () => (window as any).__lab;
  return (
    <>
      <Canvas shadows camera={{ position: CAM_HOME.pos.toArray(), fov: 40, near: 0.1, far: 80 }} dpr={1} gl={{ antialias: true, preserveDrawingBuffer: true }}>
        <Scene setKit={setKit} />
      </Canvas>
      {ui && (
        <div style={{ position: 'fixed', top: 4, left: 4, right: 4, display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 12, zIndex: 5 }}>
          {(['idle', 'laugh', 'cheer', 'sad', 'tease'] as Mood[]).map((m) => <button key={m} onClick={() => w().mood(m, 3)}>{m}</button>)}
          {KEEPERS.map((k) => <button key={k.id} style={{ fontWeight: kit === k.id ? 700 : 400 }} onClick={() => w().kit(k.id)}>{k.name}</button>)}
          {(['latt', 'medel', 'svar'] as Level[]).map((l) => <button key={l} onClick={() => w().level(l)}>{l}</button>)}
          {[[-1.3, 1.8], [1.3, 1.8], [0, 1], [-1.2, 0.2], [1.2, 0.2], [0, 0.2]].map(([x, y]) => <button key={`${x}${y}`} onClick={() => w().shoot(x, y, 12)}>{x},{y}</button>)}
          {['home', 'close', 'face', 'side', 'front'].map((v) => <button key={v} onClick={() => w().view(v)}>{v}</button>)}
        </div>
      )}
    </>
  );
}
