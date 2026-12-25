import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as THREE from 'three';
import type { Level } from '../../src/questions';
import { createWorld } from './world';
import { measureKeeper, measureThrow, type KeeperRow, type ThrowRow } from './measure';
import { strip } from './strip';

/** where each action makes sense (ball beside her |dx| and height, m); deliberately overlapping at the borders */
const FITS: Record<string, (adx: number, y: number) => boolean> = {
  body: (a) => a <= 0.55, high: (a, y) => y >= 1.3 && a <= 1.1, jump: (a, y) => y >= 1.6 && a <= 1.1,
  step: (a, y) => a >= 0.2 && a <= 1.1 && y >= 0.55 && y <= 1.6, leg: (a, y) => a >= 0.2 && a <= 1.15 && y <= 0.85, dive: (a) => a >= 0.65,
};
const FPS = [20, 30, 60, 83], LEVELS: Level[] = ['latt', 'medel', 'svar'];
// wind-up (s the player drags before the flick): none, a quick flick, a normal aim
const DRAGS = [0, 0.2, 0.6];
const XS = [-1.3, -0.85, -0.4, 0, 0.4, 0.85, 1.3], YS = [0.2, 0.6, 1.1, 1.5, 1.85];

/** every number a change is judged by; `ok` decides the exit code */
export const LIMITS = {
  aboveShoulder: 0.15, aboveHead: -0.25, forward: [0, 1.0], fpsHeight: 0.08, dragHeight: 0.15, held: 0.16, jump: 0.1,
  readOk: 0.15, reachX: 1.15, reachY: 1.95, touchRate: 0.95, limb: 0.2, limbRate: 0.9, sameRate: 0.9, limbSpread: 0.15,
  heldGap: 0.3, heldSettled: 0.17, heldJump: 0.12, rootSpeed: 6, jointSpeed: 25, floor: -0.04, slide: 0.15, cleanRate: 0.98,
};

const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const f2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '-');
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : '-');
const table = (rows: (string | number)[][]) => { const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length))); console.log(rows.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ')).join('\n')); };

export async function main(argv: string[], root: string) {
  const { values: o } = parseArgs({ args: argv, options: {
    fps: { type: 'string' }, levels: { type: 'string' }, level: { type: 'string', default: 'medel' }, speed: { type: 'string', default: '13' }, json: { type: 'string', default: 'tools/sim/out/sim.json' },
    quick: { type: 'boolean' }, drag: { type: 'string' }, shot: { type: 'string' }, strip: { type: 'string' }, who: { type: 'string', default: 'keeper' }, seed: { type: 'string', default: '7' }, to: { type: 'string', default: '1.2' },
  } });
  const fpsList = o.fps ? o.fps.split(',').map(Number) : FPS;
  const levels = (o.levels?.split(',') as Level[] | undefined) ?? (o.quick ? ['medel' as Level] : LEVELS);
  const speed = Number(o.speed), seed = Number(o.seed);
  const save = (path: string, data: string | Buffer) => { const p = resolve(root, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); return p; };
  const w = await createWorld();

  if (o.shot) {
    const [x, y] = o.shot.split(',').map(Number), shot = { aim: new THREE.Vector3(x, y, 0), speed, level: o.level as Level, fps: fpsList.length === 1 ? fpsList[0] : 30, seed, drag: o.drag ? Number(o.drag) : undefined, after: Math.max(0.8, Number(o.to) - 0.4) };
    console.log(measureKeeper(w, shot, x, y), measureThrow(w, shot.fps, speed, shot.drag ?? 0.5));
    if (o.strip) { const s = strip(w, shot, o.who as 'keeper' | 'shooter', Number(o.to)); console.log('strip', save(o.strip, s.png), 'result', s.result, '\ntiles (time from release):', s.legend); }
    return 0;
  }

  const t0 = Date.now();
  const checks: { name: string; got: string; want: string; ok: boolean }[] = [];
  const check = (name: string, ok: boolean, got: string, want: string) => checks.push({ name, ok, got, want });

  // ---- throw
  const throws: ThrowRow[] = fpsList.flatMap((fps) => (o.drag ? [Number(o.drag)] : DRAGS).flatMap((d) => (o.quick ? [13] : [10, 13, 16]).map((s) => measureThrow(w, fps, s, d))));
  console.log('\nTHROW (metres; release point relative to her bones; held = ball centre to right palm)');
  table([['fps', 'm/s', 'wind-up s', 'rel.after s', 'height', 'vs shoulder', 'vs head', 'fwd of hips', 'palm@rel', 'held p95', 'held max (in)', 'jump'],
    ...throws.map((r) => [r.fps, r.speed, r.drag, f2(r.releaseAfter), f2(r.height), f2(r.aboveShoulder), f2(r.aboveHead), f2(r.forwardOfHips), f2(r.palmDist), f2(r.heldP95), `${f2(r.heldMax)} (${r.heldWorst})`, f2(r.jump)])]);
  const all = (fn: (r: ThrowRow) => boolean) => throws.filter(fn).length;
  const n = throws.length;
  check('release above shoulder', all((r) => r.aboveShoulder >= LIMITS.aboveShoulder) === n, `min ${f2(Math.min(...throws.map((r) => r.aboveShoulder)))}`, `>= ${LIMITS.aboveShoulder} m`);
  check('release near head height', all((r) => r.aboveHead >= LIMITS.aboveHead) === n, `min ${f2(Math.min(...throws.map((r) => r.aboveHead)))}`, `>= ${LIMITS.aboveHead} m`);
  check('release not behind hips', all((r) => r.forwardOfHips >= LIMITS.forward[0] && r.forwardOfHips <= LIMITS.forward[1]) === n, `${f2(Math.min(...throws.map((r) => r.forwardOfHips)))}..${f2(Math.max(...throws.map((r) => r.forwardOfHips)))}`, `${LIMITS.forward.join('..')} m`);
  const spreads = [...new Set(throws.map((r) => `${r.speed},${r.drag}`))].map((k) => { const h = throws.filter((r) => `${r.speed},${r.drag}` === k).map((r) => r.height); return Math.max(...h) - Math.min(...h); });
  check('release height same at all fps', Math.max(...spreads) <= LIMITS.fpsHeight, `spread ${f2(Math.max(...spreads))}`, `<= ${LIMITS.fpsHeight} m`);
  const dragSpread = Math.max(...[...new Set(throws.map((r) => `${r.speed},${r.fps}`))].map((k) => { const h = throws.filter((r) => `${r.speed},${r.fps}` === k).map((r) => r.height); return Math.max(...h) - Math.min(...h); }));
  check('release height same for any wind-up', dragSpread <= LIMITS.dragHeight, `spread ${f2(dragSpread)}`, `<= ${LIMITS.dragHeight} m`);
  check('ball stays in hand while held', all((r) => r.heldMax <= LIMITS.held) === n, `max ${f2(Math.max(...throws.map((r) => r.heldMax)))}`, `<= ${LIMITS.held} m`);
  check('no ball jump at release', all((r) => r.jump <= LIMITS.jump) === n, `max ${f2(Math.max(...throws.map((r) => r.jump)))}`, `<= ${LIMITS.jump} m`);

  // ---- keeper: the same seeded grid for every level and frame rate
  const rand = rng(seed);
  const targets = (o.quick ? [-1.2, -0.5, 0, 0.5, 1.2] : XS).flatMap((x) => (o.quick ? [0.3, 1.1, 1.8] : YS).map((y) => ({ x: +(x + (rand() - 0.5) * 0.12).toFixed(2), y: +(y + (rand() - 0.5) * 0.12).toFixed(2) })));
  const rows: KeeperRow[] = [];
  for (const level of levels) for (const fps of fpsList) {
    targets.forEach((tg, i) => rows.push(measureKeeper(w, { aim: new THREE.Vector3(tg.x, tg.y, 0), speed, level, fps, seed: seed + i }, tg.x, tg.y)));
    process.stderr.write(`keeper ${level} @${fps}: ${targets.length} shots, ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
  }
  const reachable = (r: KeeperRow) => Math.abs(r.x) <= LIMITS.reachX && r.y <= LIMITS.reachY;
  const goodRead = (r: KeeperRow) => r.readErr !== null && r.readErr <= LIMITS.readOk && reachable(r);

  const misfit = (r: KeeperRow) => goodRead(r) && (!FITS[r.action](Math.abs(r.dx), r.cy) || (Math.abs(r.dx) > 0.2 && Math.sign(r.dx) !== r.side));
  console.log(`\nKEEPER (${targets.length} targets at ${speed} m/s; distances in metres, palm / toe joint to ball centre)`);
  table([['level', 'fps', 'touch', 'catch', 'good read: touch', 'intended limb→ball p50/p90', 'limb→own aim p50', 'nearest part p50/p90', 'no plan', 'wrong action', 'root m/s max', 'joint rad/s p95/max', 'floor min', 'slide p90/max'],
    ...levels.flatMap((level) => fpsList.map((fps) => {
      const g = rows.filter((r) => r.level === level && r.fps === fps), gr = g.filter(goodRead), lb = g.flatMap((r) => r.limbToBall ?? []), la = g.flatMap((r) => r.limbToAim ?? []);
      return [level, fps, pct(g.filter((r) => r.touched).length, g.length), g.filter((r) => r.caught).length, pct(gr.filter((r) => r.touched).length, gr.length), `${f2(q(lb, 0.5))} / ${f2(q(lb, 0.9))}`, f2(q(la, 0.5)),
        `${f2(q(g.map((r) => r.nearest), 0.5))} / ${f2(q(g.map((r) => r.nearest), 0.9))}`, g.filter((r) => r.plan === 'none').length, g.filter(misfit).length,
        f2(Math.max(...g.map((r) => r.rootSpeed))), `${q(g.map((r) => r.jointSpeed), 0.95).toFixed(0)} / ${Math.max(...g.map((r) => r.jointSpeed)).toFixed(0)}`, f2(Math.min(...g.map((r) => r.floorMin))), `${f2(q(g.map((r) => r.slide), 0.9))} / ${f2(Math.max(...g.map((r) => r.slide)))}`];
    }))]);
  const acts = new Map<string, number>(); rows.forEach((r) => acts.set(r.action, (acts.get(r.action) ?? 0) + 1));
  console.log('\nactions:', [...acts].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '));

  const groups = new Map<string, KeeperRow[]>(); rows.forEach((r) => { const k = `${r.level} ${r.x},${r.y}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); });
  const g = [...groups.values()];
  const same = g.filter((a) => a.every((r) => r.touched === a[0].touched)).length, sameClip = g.filter((a) => a.every((r) => r.plan === a[0].plan)).length;
  const spread = g.flatMap((a) => { const v = a.flatMap((r) => r.limbToBall ?? []); return v.length > 1 ? [Math.max(...v) - Math.min(...v)] : []; });
  console.log(`frame-rate spread per shot: same touch/no-touch ${pct(same, g.length)}, same plan ${pct(sameClip, g.length)}, limb→ball spread p50 ${f2(q(spread, 0.5))} p90 ${f2(q(spread, 0.9))} max ${f2(q(spread, 1))}`);

  const good = rows.filter(goodRead), touch = good.filter((r) => r.touched).length, close = good.filter((r) => r.limbToBall! <= LIMITS.limb).length;
  check('good read of reachable ball is touched', touch >= LIMITS.touchRate * good.length, pct(touch, good.length), `>= ${LIMITS.touchRate * 100}%`);
  check('intended limb gets to the ball (good read)', close >= LIMITS.limbRate * good.length, pct(close, good.length), `>= ${LIMITS.limbRate * 100}% within ${LIMITS.limb} m`);
  const absurd = rows.filter(misfit);
  check('action and side match where the ball goes (good read)', absurd.length === 0, `${absurd.length}/${good.length}${absurd.length ? ` e.g. ${absurd.slice(0, 3).map((r) => `${r.plan} at dx ${f2(r.dx)} y ${f2(r.cy)}`).join(', ')}` : ''}`, '0');
  check('same touch result at all fps', same >= LIMITS.sameRate * g.length, pct(same, g.length), `>= ${LIMITS.sameRate * 100}%`);
  check('same limb distance at all fps', q(spread, 0.9) <= LIMITS.limbSpread, `p90 spread ${f2(q(spread, 0.9))}`, `<= ${LIMITS.limbSpread} m`);
  const held = rows.filter((r) => r.heldGap !== null);
  const holds = (name: string, v: (r: KeeperRow) => number | null, lim: number) => {
    const h = held.filter((r) => v(r) !== null), bad = h.filter((r) => v(r)! > lim), worst = h.reduce((a, r) => (v(r)! > v(a)! ? r : a), h[0]);
    check(name, h.length > 0 && !bad.length, h.length ? `${pct(h.length - bad.length, h.length)}, worst ${f2(v(worst)!)} m (${worst.action} at ${worst.x},${worst.y} @${worst.fps})` : 'no catches', `<= ${lim} m`);
  };
  holds('caught ball never far from her palms', (r) => r.heldGap, LIMITS.heldGap);
  holds('caught ball sits in her hands', (r) => r.heldSettled, LIMITS.heldSettled);
  holds('caught ball moves only with her hands', (r) => r.heldJump, LIMITS.heldJump);
  console.log('\ncatches by action:', [...held.reduce((m, r) => m.set(r.action, (m.get(r.action) ?? 0) + 1), new Map<string, number>())].map(([k, v]) => `${k} ${v}`).join(', '));
  const clean = (name: string, fn: (r: KeeperRow) => boolean, worst: string, want: string) => { const c = rows.filter(fn).length; check(name, c >= LIMITS.cleanRate * rows.length, `${pct(c, rows.length)}, worst ${worst}`, want); };
  clean('no root teleport', (r) => r.rootSpeed <= LIMITS.rootSpeed, `${f2(Math.max(...rows.map((r) => r.rootSpeed)))} m/s`, `<= ${LIMITS.rootSpeed} m/s in ${LIMITS.cleanRate * 100}%`);
  clean('no joint spikes', (r) => r.jointSpeed <= LIMITS.jointSpeed, `${Math.max(...rows.map((r) => r.jointSpeed)).toFixed(0)} rad/s`, `<= ${LIMITS.jointSpeed} rad/s in ${LIMITS.cleanRate * 100}%`);
  clean('feet above floor', (r) => r.floorMin >= LIMITS.floor, `${f2(Math.min(...rows.map((r) => r.floorMin)))} m`, `>= ${LIMITS.floor} m in ${LIMITS.cleanRate * 100}%`);
  clean('planted feet do not slide', (r) => r.slide <= LIMITS.slide, `${f2(Math.max(...rows.map((r) => r.slide)))} m`, `<= ${LIMITS.slide} m in ${LIMITS.cleanRate * 100}%`);

  console.log('\nCHECKS');
  table(checks.map((c) => [c.ok ? 'PASS' : 'FAIL', c.name, c.got, `want ${c.want}`]));
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} pass, ${((Date.now() - t0) / 1000).toFixed(0)}s, ${save(o.json!, JSON.stringify({ args: argv, limits: LIMITS, checks, throws, keeper: rows }, null, 1))}`);
  return checks.every((c) => c.ok) ? 0 : 1;
}
