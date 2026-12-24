// @ts-nocheck
// Run with node --test src/three/keeper/motion.test.ts
import { register } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Bone, Quaternion, Vector3, MathUtils } from 'three';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, next) {
  try { return await next(s, c); } catch (e) { if (s.startsWith('.')) return next(s + '.ts', c); throw e; }
}`));
const { LEVEL, planSave, readAfter, withRead, READ_START, READ_FULL } = await import('./plan.ts');
const { blockHand, blockFoot } = await import('./saves.ts');
const { KeeperLimits } = await import('./limits.ts');
const { lookTarget } = await import('./look.ts');
const { launch, predict } = await import('../physics.ts');
const { BALL_READY, KEEPER_HOME } = await import('../constants.ts');

const plan = (x, y, speed = 12, level = LEVEL.svar) => {
  const shot = predict(launch(BALL_READY, new Vector3(x, y, 0), speed, 0), KEEPER_HOME.z);
  return planSave(shot.path, shot.onTarget, level.react, 0, 0, KEEPER_HOME.z, level, 0, () => 0.25, 'anna');
};

test('contact is interpolated between prediction samples', () => {
  const path = Array.from({ length: 31 }, (_, i) => new Vector3(i / 60, 1, 7.25 - i * 0.25)); // within her reach (plan caps it)
  const p = planSave(path, true, 0.2, 0, 0, 0.6, LEVEL.svar, 0, () => 0, 'anna');
  assert.ok(Math.abs(p.tC - 24.4 / 60) < 1e-8);
  assert.ok(p.P.distanceTo(new Vector3(24.4 / 60, 1, 1.15)) < 1e-8);
  assert.equal(planSave(path, true, 0.5, 0, 0, 0.6, LEVEL.svar, 0, () => 0, 'anna'), null);
});

test('central shots stay between the palms, wide shots dive only with enough lead time', () => {
  const center = plan(0, 1);
  const a = new Vector3(), b = new Vector3();
  assert.ok(!center.lateral && !center.leg);
  assert.ok(blockHand(center, 0, a) && blockHand(center, 1, b));
  assert.ok(a.x < center.P.x && b.x > center.P.x);
  for (const sign of [-1, 1]) {
    const wide = plan(sign * 1.35, 1);
    assert.ok(wide.lateral && wide.side === sign);
    assert.ok(blockHand(wide, sign > 0 ? 1 : 0, a));
    assert.ok(!blockHand(wide, sign > 0 ? 0 : 1, b));
    assert.ok(!plan(sign * 1.35, 1, 17).lateral);
  }
});

test('low saves move the near foot, leave the support planted and recover', () => {
  for (const sign of [-1, 1]) {
    const p = plan(sign * 0.8, 0.15), near = sign > 0 ? 1 : 0;
    assert.ok(p.leg && !p.lateral);
    const plant = new Vector3(sign * 0.25, 0.08, 0.65);
    const ankle = plant.clone(), hand = new Vector3();
    assert.equal(blockFoot(p, near, p.tPush, ankle), 0);
    assert.equal(blockFoot(p, near, p.tC, ankle), 1);
    assert.ok(ankle.distanceTo(p.P) < 0.16);
    assert.ok(blockHand(p, near, hand) && hand.y > ankle.y + 0.45);
    const support = plant.clone().multiply(new Vector3(-1, 1, 1));
    const fixed = support.clone();
    blockFoot(p, 1 - near, p.tC, support);
    assert.ok(support.equals(fixed));
    assert.equal(blockFoot(p, near, p.tLand, plant.clone()), 0);
  }
});

test('the keeper watches the ball instead of turning to the reticle behind her', () => {
  const frame = { aim: new Vector3(1, 1, 0), ball: { phase: 'drag', pos: BALL_READY } };
  const b = { phase: 'ready', ex: { look: 'ball' } };
  assert.ok(lookTarget(b, frame, new Vector3()).equals(BALL_READY));
});

function fixture() {
  const bones = new Map();
  for (const side of ['r', 'l']) {
    for (const chain of [['upperarm', 'lowerarm', 'hand'], ['thigh', 'calf', 'foot']]) {
      let parent = new Bone();
      for (const name of chain) {
        const joint = new Bone();
        joint.position.set(0, 1, 0);
        if (name === chain[1]) joint.rotation.x = 0.25;
        parent.add(joint);
        bones.set(name + '_' + side, joint);
        parent = joint;
      }
    }
  }
  const bone = (name) => bones.get(name);
  return { bone, limits: new KeeperLimits({ bone }) };
}
const rad = MathUtils.degToRad;
const identity = new Quaternion();

test('limits wrist and ankle rotation, knee and elbow flexion, without changing bone lengths', () => {
  const { bone, limits } = fixture();
  for (const name of ['hand_l', 'foot_r', 'lowerarm_r', 'calf_l']) bone(name).rotation.x = rad(175);
  limits.apply(1 / 60);
  for (const [name, max] of [['hand_l', 65], ['foot_r', 55], ['lowerarm_r', 145], ['calf_l', 145]]) {
    assert.ok(Math.abs(bone(name).quaternion.angleTo(identity) - rad(max)) < 1e-6);
    assert.equal(bone(name).position.length(), 1);
  }
});

test('correcting a sideways elbow bend preserves the wrist position', () => {
  const { bone, limits } = fixture();
  bone('lowerarm_r').rotation.set(0, 0, rad(70));
  const wrist = () => bone('hand_r').getWorldPosition(new Vector3());
  const before = wrist();
  limits.apply(1 / 60);
  assert.ok(bone('upperarm_r').quaternion.angleTo(identity) > rad(60));
  assert.ok(wrist().distanceTo(before) < 1e-6);
});

test('joint speed limits use elapsed time and reset cleanly between replays', () => {
  for (const fps of [30, 60, 120]) {
    const { bone, limits } = fixture();
    const q = bone('upperarm_l').quaternion;
    limits.apply(1 / fps);
    q.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
    limits.apply(1 / fps);
    assert.ok(Math.abs(q.angleTo(identity) * fps - 24) < 1e-6);
    limits.reset();
    q.identity();
    limits.apply(1 / fps);
    assert.ok(q.equals(identity));
  }
});

test('a long aim lets the keeper read the shot: nothing at first, then quicker and sharper, never worse', () => {
  assert.equal(readAfter(0), 0); assert.equal(readAfter(READ_START), 0); assert.equal(readAfter(READ_FULL + 1), 1);
  let prev = 0; for (let t = 0; t <= READ_FULL + 0.5; t += 0.1) { const r = readAfter(t); assert.ok(r >= prev - 1e-9); prev = r; }
  for (const lvl of Object.values(LEVEL)) {
    assert.deepEqual(withRead(lvl, 0), lvl);
    const r = withRead(lvl, 1);
    assert.ok(r.react < lvl.react && r.err < lvl.err && r.wrong <= lvl.wrong && r.flinch <= lvl.flinch && r.reach >= lvl.reach);
  }
  assert.ok(LEVEL.latt.readK < LEVEL.medel.readK && LEVEL.medel.readK <= LEVEL.svar.readK); // easy keeps more corners open
});
