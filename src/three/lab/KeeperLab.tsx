import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../Stage';
import { Keeper, type KeeperHandle } from '../keeper/Keeper';
import { KEEPERS, kitFor, type KeeperId } from '../../keepers';
import type { KeeperFrame, Mood, BallEvent } from '../types';
import type { Level } from '../../questions';
import { FX, setFx } from '../keeper/fx';
import { motionMetrics, type MetricRun } from './motionMetrics';
import { libraryFromJson, setClipLibrary, type PlayOpts } from '../character/clips';
import { loadAnna } from '../keeper/anna';
import { BALL_R, BALL_READY, CAM_HOME, GOAL_H, GOAL_HALF, KEEPER_HOME, POST } from '../constants';
import { PHYS_DT, ShotJudge, launch, predict, stepBall } from '../physics';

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
  ev: null as Ev, paused: false, exactRead: false, t: 0, evT: 0,
  ball: { phase: 'ready' as 'ready' | 'flying' | 'done', pos: BALL_READY.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3() },
  acc: 0, judge: new ShotJudge(), events: [] as BallEvent[], touchPart: '', touchAt: new THREE.Vector3(),
  aim: null as THREE.Vector3 | null, moodUntil: 0, result: '' as string, autoMood: true, stats: { saves: 0, shots: 0 },
  caught: false, catchOn: true, variant: null as number | null, big: false, touchedOnce: false, floorBounces: 0, trail: [] as THREE.Vector3[],
};

// Replay the same flight, contacts and verdict as Court3D. A touch can
// deflect the ball into the net, so only the judge can call a save.
function ballStep(dt: number, api: KeeperHandle) {
  const b = sim.ball;
  if (b.phase !== 'flying') return;
  sim.acc += dt;
  while (sim.acc >= PHYS_DT) {
    sim.acc -= PHYS_DT;
    sim.events.length = 0;
    stepBall(b, PHYS_DT, api.colliders(), sim.events);
    for (const e of sim.events) {
      if (e.type === 'floor') sim.floorBounces++;
      if (e.type !== 'keeper') continue;
      if (!sim.touchedOnce) {
        sim.touchedOnce = true; sim.touchPart = e.part; sim.touchAt.copy(e.point);
      }
      api.touched(e);
      if (sim.catchOn && !sim.caught && api.grip(b.pos, e.speed, 1)) { sim.caught = true; b.vel.set(0, 0, 0); b.spin.set(0, 0, 0); sim.result = 'save'; api.outcome('save'); sim.stats.shots++; sim.stats.saves++; if (sim.autoMood) { sim.mood = 'cheer'; sim.moodUntil = sim.t + 2.2; } }
    }
    const result = sim.judge.feed(sim.events, b, PHYS_DT);
    if (!result) continue;
    sim.result = result;
    api.outcome(result);
    sim.stats.shots++;
    if (result === 'save') sim.stats.saves++;
    if (sim.autoMood && (result === 'save' || result === 'goal' || result === 'corner')) {
      sim.mood = result === 'save' ? 'cheer' : 'sad';
      sim.moodUntil = sim.t + 2.2;
    }
  }
  if (sim.result && (b.pos.z > 9 || sim.t > sim.evT + 3)) b.phase = 'done';
}

function fire(x: number, y: number, speed: number, api: KeeperHandle) {
  sim.ball = { ...launch(BALL_READY, new THREE.Vector3(x, y, 0), speed, 0), phase: 'flying' };
  sim.caught = false; sim.touchedOnce = false; sim.touchPart = ''; sim.result = ''; sim.floorBounces = 0;
  sim.evT = sim.t; sim.judge.reset(); sim.acc = 0;
  api.shot(predict(sim.ball, KEEPER_HOME.z));
}

function frameFor(): KeeperFrame {
  const b = sim.ball;
  return { level: sim.level, goals: sim.goals, mood: sim.mood, ball: b.phase === 'done' ? { phase: 'done', pos: b.pos, vel: b.vel } : { phase: b.phase === 'flying' ? 'flying' : 'ready', pos: b.pos, vel: b.vel }, aim: sim.aim, time: sim.t };
}

function Scene({ setKit, frame }: { setKit: (k: KeeperId) => void; frame: React.RefObject<HTMLInputElement> }) {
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

  const reset = () => { sim.caught = false; api.current!.reset(); if (sim.variant !== null) { const br = api.current!.brain(); br.lockVar = true; br.moodVar = sim.variant; br.moodBig = sim.big; } sim.t = 0; sim.mood = 'idle'; sim.moodUntil = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.aim = null; };
  const step = (dt: number) => {
    sim.t += dt;
    if (sim.mood !== 'idle' && sim.moodUntil > 0 && sim.t > sim.moodUntil) { sim.mood = 'idle'; sim.moodUntil = 0; }
    api.current!.holding(sim.caught ? sim.ball.pos : null);
    api.current!.update(dt, frameFor());
    if (sim.caught) api.current!.hold(sim.ball.pos, sim.ball.pos);
    else ballStep(dt, api.current!);
  };
  useFrame((_, dt) => {
    if (!sim.paused) step(Math.min(dt, 1 / 20));
    if (frame.current && !sim.paused) frame.current.value = String(Math.min(180, Math.round(sim.t * 60)));
    const m = ballMesh.current; if (m) { m.visible = sim.ball.phase !== 'done'; m.position.copy(sim.ball.pos); }
  });

  useEffect(() => {
    const A = () => api.current!;
    const run = (ev: Ev, t: number) => {
      reset(); sim.ev = ev; const dt = 1 / 60;
      if (ev?.kind === 'mood') { sim.mood = ev.m; }
      if (ev?.kind === 'shot') {
        A().brain().exactRead = sim.exactRead;
        fire(ev.x, ev.y, ev.speed, A());
      }
      for (let s = 0; s < Math.round(t / dt); s++) step(dt);
      (window as any).__post?.();
    };
    (window as any).__lab = {
      sim,
      shoot: (x: number, y: number, speed = 12) => { sim.paused = false; run({ kind: 'shot', x, y, speed }, 0); },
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
          for (let k = 0; k < 180 && !sim.result; k++) step(1 / 60);
          const ok = sim.result === 'save'; st.n++; if (ok) st.s++;
          if (GOAL_HALF - Math.abs(x) < 0.4) { st.cn++; if (ok) st.cs++; }
          if (Math.abs(x) < 0.5) { st.nn++; if (ok) st.ns++; }
          if (ok && GOAL_HALF - Math.abs(x) < 0.4) (types['_corner'] as any as string[] ?? ((types['_corner'] as any) = [])).push(`${x.toFixed(2)},${y.toFixed(2)} ${sim.touchPart} P=${A().brain().plan?.P.x.toFixed(2)},${A().brain().plan?.P.y.toFixed(2)} ${nm()} bx=${A().brain().x.toFixed(2)}`);
          const k = nm(); (types[k] ??= [0, 0, 0, 0])[0]++; { const mi = A().clipDir()?.miss ?? -1; if (mi >= 0) { types[k][2] += mi; types[k][3]++; } } if (ok) types[k][1]++;
        }
        sim.autoMood = true; setFx({ clips: true }); reset();
        return { level, ...st, rate: +(st.s / st.n * 100).toFixed(0), corners: +(st.cs / Math.max(1, st.cn) * 100).toFixed(0), near: +(st.ns / Math.max(1, st.nn) * 100).toFixed(0), types };
      },
      missDump: (level: Level, shots: number[][]) => {
        sim.autoMood = false; sim.paused = true; sim.level = level; const out: string[] = [];
        for (const [x, y] of shots) { A().reset(40); sim.t = 0; sim.ball.phase = 'ready'; sim.ball.pos.copy(BALL_READY); sim.result = ''; sim.touchedOnce = false; for (let i = 0; i < 40; i++) step(1 / 60); fire(x, y, 12, A()); for (let i = 0; i < 80 && !sim.touchedOnce && !sim.result; i++) step(1 / 60); const d = A().clipDir()!; out.push(`${x},${y} ${sim.touchedOnce ? 'TOUCH' : 'miss'} ${d.saveName} d=${d.miss.toFixed(2)} ${d.missV}`); }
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
      /** dev: pose a clip (or the stance) and hold the ball between her palms like the game does (hold() -> holding()), a few frames so the grip settles */
      gripAt: (name: string | null, t = 0, frames = 8, mood?: Mood) => {
        sim.paused = true; const a = A(); sim.ball.phase = 'ready'; const o = new THREE.Vector3(), prev = new THREE.Vector3(0, 1.2, KEEPER_HOME.z + 0.3);
        if (name) a.clips()!.anchor.z = KEEPER_HOME.z; if (name) (window as any).__lab.clipAt(name, t);
        for (let k = 0; k < frames; k++) { a.hold(k ? sim.ball.pos : prev, o); sim.ball.pos.copy(o); a.holding(sim.ball.pos); if (k) a.update(1 / 60, frameFor()); }
        void mood; return sim.ball.pos.toArray().map((v) => +v.toFixed(2));
      },
      /** dev: hold a ball at a world point in the stance (two hands, or `one` hand) for a few frames; returns the ball */
      gripBall: (x: number, y: number, z: number, one = false, frames = 30) => {
        sim.paused = true; sim.ball.phase = 'ready'; const a = A(), g = (window as any).__keeperGrip?.(); if (g) g.twoHand = !one;
        sim.ball.pos.set(x, y, z); for (let k = 0; k < frames; k++) { a.holding(sim.ball.pos); a.update(1 / 60, frameFor()); } return sim.ball.pos.toArray();
      },
      /** dev: the first `n` samples of a bone's local quaternion (x,y,z) after `warm` settled frames, stepping the full sim (like metrics) */
      series: (bone: string, n = 40, dt = 1 / 60, warm = 120, still = true) => {
        sim.autoMood = false; sim.paused = true; reset(); const rig = A().rig()!; if (still) { const bb = A().brain(); bb.nextWander = 1e9; bb.tx = bb.x; }
        for (let i = 0; i < warm; i++) step(dt); const out: number[][] = [];
        for (let i = 0; i < n; i++) { step(dt); const q = rig.bone(bone).quaternion; out.push([q.x, q.y, q.z].map((v) => +v.toFixed(4))); }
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
          ['foot_r', 'foot_l'].forEach((n, k) => { rig.bone(n).getWorldPosition(v); const j = v.distanceTo(prev[k]); if (i > 0 && j > 0.04) out.push(`${i}:${n}:${(j * 100).toFixed(0)}cm stage=${d?.stageName} ph=${A().brain().phase} lock=${L?.footLocked(k)}`); prev[k].copy(v); });
        }
        sim.autoMood = true; reset(); return out;
      },
      metrics: (names?: string[], dtMode: boolean | number = false) => {
        const SC: Record<string, [Ev, number]> = {
          save1: [{ kind: 'shot', x: 0.15, y: 1.3, speed: 12 }, 3.4], save2: [{ kind: 'shot', x: 0, y: 0.3, speed: 12 }, 3.4], save3: [{ kind: 'shot', x: -0.8, y: 1.0, speed: 12 }, 3.4], save4: [{ kind: 'shot', x: 1.3, y: 1.9, speed: 12 }, 3.4],
          dive: [{ kind: 'shot', x: 1.3, y: 0.2, speed: 12 }, 3.4], diveLow: [{ kind: 'shot', x: 1.3, y: 0.3, speed: 12 }, 6.5], diveHi: [{ kind: 'shot', x: -1.4, y: 1.6, speed: 12 }, 6.5], diveLowL: [{ kind: 'shot', x: -1.3, y: 0.25, speed: 12 }, 6.5], laugh: [{ kind: 'mood', m: 'laugh' }, 3], cheer: [{ kind: 'mood', m: 'cheer' }, 3], sad: [{ kind: 'mood', m: 'sad' }, 3], tease: [{ kind: 'mood', m: 'tease' }, 3], idle: [null, 8], shuffle: [null, 7], jIdle: [null, 6], jStill: [null, 6], jAim: [null, 6], jHold: [{ kind: 'shot', x: 0.1, y: 1.2, speed: 11 }, 7],
        };
        const out: Record<string, MetricRun> = {}; sim.autoMood = false; sim.paused = true;
        for (const n of names ?? Object.keys(SC)) {
          const [ev, T] = SC[n]; const m = motionMetrics(A().rig()!, () => A().brain(), 50, (i) => !!A().clips()?.footLocked(i), () => !!A().clips()?.cur);
          reset(); for (let i = 0; i < 60; i++) { step(1 / 60); m.sample(1 / 60, false); } // settle (not measured)
          if (n === 'jStill') { const bb = A().brain(); bb.nextWander = 1e9; bb.tx = bb.x; }
          m.reset(); sim.ev = ev; if (ev?.kind === 'mood') sim.mood = ev.m; if (ev?.kind === 'shot') fire(ev.x, ev.y, ev.speed, A());
          for (let i = 0; i < Math.round(T * 60); i++) { const dt = typeof dtMode === 'number' ? dtMode : dtMode ? (i % 2 ? 1 / 45 : 1 / 120) : 1 / 60; if (n === 'jStill' && i === 0) { const bb = A().brain(); bb.nextWander = 1e9; bb.tx = bb.x; } if (n === 'jAim') { const t = i / 60; sim.aim = new THREE.Vector3(Math.sin(t * 1.3) * 1.4, 1, 0); } if (n === 'shuffle') { const t = i / 60; sim.aim = t < 0.5 ? null : t < 2 ? new THREE.Vector3(1.6, 1, 0) : t < 3.5 ? new THREE.Vector3(-1.4, 1, 0) : t < 5 ? new THREE.Vector3(0.5, 1, 0) : null; } step(dt); m.sample(dt, n === 'jHold' ? i > 150 : true); }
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
  const frame = useRef<HTMLInputElement>(null);
  const ui = new URLSearchParams(location.search).get('ui') !== '0';
  const w = () => (window as any).__lab;
  return (
    <>
      <Canvas shadows camera={{ position: CAM_HOME.pos.toArray(), fov: 40, near: 0.1, far: 80 }} dpr={1} gl={{ antialias: true, preserveDrawingBuffer: true }}>
        <Scene setKit={setKit} frame={frame} />
      </Canvas>
      {ui && (
        <div style={{ position: 'fixed', top: 4, left: 4, right: 4, display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 12, color: '#142139', zIndex: 5 }}>
          {(['idle', 'laugh', 'cheer', 'sad', 'tease'] as Mood[]).map((m) => <button key={m} onClick={() => w().mood(m, 3)}>{m}</button>)}
          {KEEPERS.map((k) => <button key={k.id} style={{ fontWeight: kit === k.id ? 700 : 400 }} onClick={() => w().kit(k.id)}>{k.name}</button>)}
          {(['latt', 'medel', 'svar'] as Level[]).map((l) => <button key={l} onClick={() => w().level(l)}>{l}</button>)}
          {[[-1.3, 1.8], [1.3, 1.8], [-1.3, 1], [1.3, 1], [0, 1], [-0.8, 0.15], [0.8, 0.15], [-1.2, 0.2], [1.2, 0.2], [0, 0.2]].map(([x, y]) => <button key={`${x}${y}`} onClick={() => w().shoot(x, y, 12)}>{x},{y}</button>)}
          {['home', 'close', 'face', 'side', 'front'].map((v) => <button key={v} onClick={() => w().view(v)}>{v}</button>)}
          <label style={{ color: 'white', background: '#142139', padding: 4 }}>
            Replay frame <input ref={frame} type="range" min={1} max={180} defaultValue={32} onChange={(e) => w().scrub(+e.target.value / 60)} />
          </label>
          <button onClick={() => w().pause(!sim.paused)}>Pause / play</button>
          <label style={{ color: 'white', background: '#142139', padding: 4 }}>
            <input type="checkbox" defaultChecked={sim.exactRead} onChange={(e) => {
              sim.exactRead = e.target.checked;
              if (sim.ev?.kind === 'shot' && frame.current) w().scrub(frame.current.valueAsNumber / 60);
            }} /> Exact read
          </label>
        </div>
      )}
    </>
  );
}
