// @ts-nocheck
// Run: node --test src/three/flick.test.ts
import { register } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, next) {
  try { return await next(s, c); } catch (e) { if (s.startsWith('.')) return next(s + '.ts', c); throw e; }
}`));
const THREE = await import('three');
const { flickToShot, dragAim, reachGain } = await import('./flick.ts');
const { CAM_HOME, BALL_READY, SHOT_SPEED_MIN, SHOT_SPEED_MAX } = await import('./constants.ts');

for (const size of [{ width: 420, height: 560 }, { width: 420, height: 860 }, { width: 1280, height: 800 }]) {
  const cam = new THREE.PerspectiveCamera(40, size.width / size.height, 0.1, 100);
  cam.position.copy(CAM_HOME.pos); cam.lookAt(CAM_HOME.look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const scr = (v) => { const p = v.clone().project(cam); return { x: (p.x * 0.5 + 0.5) * size.width, y: (-p.y * 0.5 + 0.5) * size.height }; };
  const B = scr(BALL_READY);
  // straight swipe from the ball through screen point S at speed u (H/s), ending where it is extrapolated from
  const swipe = (S, u, bend = 0) => {
    const dx = S.x - B.x, dy = S.y - B.y, reach = Math.hypot(dx, dy), len = reach / reachGain(u);
    const px = (u * size.height) / 1000; // px per ms
    const n = Math.max(6, Math.round(len / px / 8)), out = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n, off = bend * Math.sin(Math.PI * f) * len;
      out.push({ x: B.x + (dx / reach) * len * f - (dy / reach) * off, y: B.y + (dy / reach) * len * f + (dx / reach) * off, t: 1000 + (len * f) / px });
    }
    return out;
  };
  test(`WYSIWYG aim ${size.width}x${size.height}`, () => {
    for (const [x, y] of [[0, 1], [-1.2, 0.5], [1.3, 1.8], [0.5, 0.3], [-1.4, 1.9], [0, 1.9], [1, 1]]) {
      for (const u of [1.0, 1.8, 3]) {
        const r = flickToShot(swipe(scr(new THREE.Vector3(x, y, 0)), u), cam, size, BALL_READY);
        assert.ok(r, `null at ${x},${y}`);
        const err = Math.hypot(r.aim.x - x, r.aim.y - y);
        assert.ok(err < 0.3, `target ${x},${y} u=${u} -> ${r.aim.x.toFixed(2)},${r.aim.y.toFixed(2)} (err ${err.toFixed(2)})`);
        assert.ok(r.speed >= SHOT_SPEED_MIN && r.speed <= SHOT_SPEED_MAX && Math.abs(r.curve) < 0.05);
      }
    }
  });
  test(`speed and rejection ${size.width}x${size.height}`, () => {
    const T = scr(new THREE.Vector3(0, 1, 0));
    const slow = flickToShot(swipe(T, 0.2), cam, size, BALL_READY);
    assert.equal(slow, null);
    const down = [{ x: B.x, y: B.y, t: 0 }, { x: B.x, y: B.y + 100, t: 50 }, { x: B.x, y: B.y + 200, t: 100 }];
    assert.equal(flickToShot(down, cam, size, BALL_READY), null);
    const a = flickToShot(swipe(T, 1.2), cam, size, BALL_READY), b = flickToShot(swipe(T, 3.2), cam, size, BALL_READY);
    assert.ok(b.speed > a.speed + 3, `${a.speed} vs ${b.speed}`);
    const da = dragAim(swipe(T, 1.5).slice(0, 5), cam, size, BALL_READY);
    assert.ok(da && Math.abs(da.x) < 0.5);
  });
  test(`curved swipe gives curve ${size.width}x${size.height}`, () => {
    const T = scr(new THREE.Vector3(0, 1, 0));
    const r = flickToShot(swipe(T, 1.8, 0.25), cam, size, BALL_READY), l = flickToShot(swipe(T, 1.8, -0.25), cam, size, BALL_READY);
    assert.ok(Math.abs(r.curve) > 0.3 && r.curve * l.curve < 0, `${r.curve} ${l.curve}`);
  });
}

{
  const { dragShot } = await import('./flick.ts');
  const { guidePath } = await import('./physics.ts');
  const size = { width: 420, height: 740 };
  const cam = new THREE.PerspectiveCamera(40, size.width / size.height, 0.1, 100);
  cam.position.copy(CAM_HOME.pos); cam.lookAt(CAM_HOME.look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const p0 = BALL_READY.clone().project(cam);
  const B = { x: (p0.x * 0.5 + 0.5) * size.width, y: (-p0.y * 0.5 + 0.5) * size.height };
  const line = (n, dx, dy, ms) => Array.from({ length: n + 1 }, (_, i) => ({ x: B.x + dx * i / n, y: B.y + dy * i / n, t: 1000 + ms * i / n }));
  test('dragShot: null for taps, slow drags and downward drags', () => {
    assert.equal(dragShot(line(1, 0, -3, 50), cam, size, BALL_READY), null);
    assert.equal(dragShot(line(10, 0, -150, 4000), cam, size, BALL_READY), null);
    assert.equal(dragShot(line(10, 0, 150, 200), cam, size, BALL_READY), null);
  });
  test('dragShot matches flickToShot at release and is stable while the finger rests', () => {
    const s = line(12, 40, -200, 150);
    const d = dragShot(s, cam, size, BALL_READY), f = flickToShot(s, cam, size, BALL_READY);
    assert.ok(d && f && d.aim.distanceTo(f.aim) < 1e-6 && Math.abs(d.speed - f.speed) < 1e-6);
    const rest = [...s, ...Array.from({ length: 20 }, (_, i) => ({ ...s[s.length - 1], t: s[s.length - 1].t + 20 * (i + 1) }))];
    const r = dragShot(rest, cam, size, BALL_READY);
    assert.ok(r && r.aim.distanceTo(d.aim) < 0.05 && Math.abs(r.speed - d.speed) < 0.5, 'rest');
    const sm = { aim: new THREE.Vector3(5, 3, 0), speed: 10, curve: 0 };
    assert.equal(dragShot(s, cam, size, BALL_READY, sm), sm);
    assert.ok(sm.aim.x < 5 && sm.speed > 10);
  });
  test('guidePath reaches the aim point', () => {
    const g = guidePath(BALL_READY, { aim: new THREE.Vector3(1.4, 1.9, 0), speed: 13, curve: 0 });
    assert.ok(g.onTarget && g.corner && g.target.distanceTo(new THREE.Vector3(1.4, 1.9, 0)) < 0.1 && g.path.length > 5);
    const m = guidePath(BALL_READY, { aim: new THREE.Vector3(3.5, 1, 0), speed: 13, curve: 0 });
    assert.ok(!m.onTarget);
  });
}
