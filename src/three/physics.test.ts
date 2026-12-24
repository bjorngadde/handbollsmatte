// @ts-nocheck
// Run: node --test src/three/physics.test.ts   (a tiny resolve hook lets node load the extensionless imports)
import { register } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, next) {
  try { return await next(s, c); } catch (e) { if (s.startsWith('.')) return next(s + '.ts', c); throw e; }
}`));
const THREE = await import('three');
const { launch, stepBall, ShotJudge, predict, PHYS_DT, spinFor } = await import('./physics.ts');
const { BALL_READY, GOAL_HALF } = await import('./constants.ts');

function run(ball, caps = [], tmax = 4) {
  const judge = new ShotJudge(); judge.reset();
  const evs = []; const all = [];
  for (let t = 0; t < tmax; t += PHYS_DT) {
    evs.length = 0; stepBall(ball, PHYS_DT, caps, evs); all.push(...evs);
    const r = judge.feed(evs, ball, PHYS_DT);
    if (r) return { r, all, t };
  }
  return { r: null, all, t: tmax };
}
const shot = (x, y, speed = 12, curve = 0) => launch(BALL_READY.clone(), new THREE.Vector3(x, y, 0), speed, curve);

test('centred shot is a goal', () => assert.equal(run(shot(0, 1)).r, 'goal'));
test('shot at the corner is a corner', () => assert.equal(run(shot(1.35, 1.7)).r, 'corner'));
test('wide shot is a miss', () => assert.equal(run(shot(2.5, 1)).r, 'miss'));
test('shot over the bar is a miss', () => assert.equal(run(shot(0, 3)).r, 'miss'));
test('launch hits its aim without spin', () => {
  for (const [x, y, s] of [[0, 1, 12], [-1, 0.4, 15], [1.2, 1.8, 10], [0.3, 1.2, 17], [-1.4, 1.9, 9.5]]) {
    const b = shot(x, y, s); let hit = null; const ev = [];
    for (let i = 0; i < 600 && !hit; i++) { const z0 = b.pos.z, p0 = b.pos.clone(); stepBall(b, PHYS_DT, [], ev); if (z0 >= 0 && b.pos.z < 0) hit = p0.lerp(b.pos, z0 / (z0 - b.pos.z)); }
    assert.ok(hit && Math.hypot(hit.x - x, hit.y - y) < 0.05, `aim ${x},${y} got ${hit && hit.x.toFixed(3)},${hit && hit.y.toFixed(3)}`);
  }
});
test('curve bends but still arrives at the aim', () => {
  const b = shot(0.5, 1.2, 12, 1);
  assert.ok(b.vel.x < -0.05, 'released off to the left of the aim for a rightward bend');
  assert.equal(run(b).r, 'goal');
});
test('a capsule in front is a save', () => {
  const cap = { a: new THREE.Vector3(0, 0, 0.6), b: new THREE.Vector3(0, 1.8, 0.6), r: 0.25, part: 'torso' };
  assert.equal(run(shot(0, 1), [cap]).r, 'save');
});
test('a slow lob is weak', () => {
  const b = { pos: BALL_READY.clone(), vel: new THREE.Vector3(0, 1.5, -2.6), spin: new THREE.Vector3() };
  assert.equal(run(b).r, 'weak');
});
test('shot at the post centre registers post', () => {
  assert.equal(run(shot(-GOAL_HALF - 0.04, 1)).r, 'post');
  assert.equal(run(shot(GOAL_HALF + 0.04, 2.04)).r, 'post');
});
test('goal events fire once and net holds the ball', () => {
  const b = shot(0, 1, 16), ev = [], all = [];
  for (let i = 0; i < 240 * 3; i++) { ev.length = 0; stepBall(b, PHYS_DT, [], ev); all.push(...ev); }
  assert.equal(all.filter((e) => e.type === 'goal').length, 1);
  assert.ok(all.some((e) => e.type === 'net'));
  assert.ok(b.pos.z < 0 && b.pos.z > -1.35 && Math.abs(b.pos.x) < GOAL_HALF, `ball ended at ${b.pos.toArray()}`);
});
test('predict agrees', () => {
  const p = predict(shot(0.4, 1.1), 0.6);
  assert.ok(p.onTarget && Math.abs(p.cross.x - 0.4) < 0.1 && p.t > 0.3 && p.t < 1.2 && p.path.length > 20);
});
test('full sidespin bends a 12 m/s shot 0.5-0.9 m over 7 m', () => {
  const b = shot(0, 1.2, 12, 0); b.spin.copy(spinFor(1)); const ev = [];
  while (b.pos.z > 0) stepBall(b, PHYS_DT, [], ev);
  assert.ok(b.pos.x > 0.5 && b.pos.x < 0.9, `bend ${b.pos.x}`);
});
test('a bounce shot (studsskott) goes in', () => {
  const b = { pos: BALL_READY.clone(), vel: new THREE.Vector3(0, -2.5, -13), spin: new THREE.Vector3() };
  const { r, all } = run(b);
  assert.ok(all.some((e) => e.type === 'floor'));
  assert.equal(r, 'goal');
});
test('a keeper parry onto the post and out is a save, not a post', () => {
  const j = new ShotJudge(), b = { pos: new THREE.Vector3(1.4, 1, 0.3), vel: new THREE.Vector3(3, 0, -4), spin: new THREE.Vector3() }, P = new THREE.Vector3();
  assert.equal(j.feed([{ type: 'keeper', point: P, part: 'arm', speed: 10 }], b, PHYS_DT), null);
  assert.equal(j.feed([{ type: 'post', point: P, speed: 5 }], b, PHYS_DT), null);
  b.vel.set(3, 0, 2); b.pos.z = 0.4; // bounces back out
  let r = null; for (let i = 0; i < 200 && !r; i++) r = j.feed([], b, PHYS_DT);
  assert.equal(r, 'save');
});
