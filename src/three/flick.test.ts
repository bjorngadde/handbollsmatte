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
const { flickToShot, FlickGesture } = await import('./flick.ts');
const { CAM_HOME, BALL_READY, SHOT_SPEED_MIN, SHOT_SPEED_MAX } = await import('./constants.ts');

for (const size of [{ width: 420, height: 560 }, { width: 420, height: 860 }, { width: 1280, height: 800 }]) {
  const cam = new THREE.PerspectiveCamera(40, size.width / size.height, 0.1, 100);
  cam.position.copy(CAM_HOME.pos); cam.lookAt(CAM_HOME.look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const scr = (v) => { const p = v.clone().project(cam); return { x: (p.x * 0.5 + 0.5) * size.width, y: (-p.y * 0.5 + 0.5) * size.height }; };
  const B = scr(BALL_READY);
  // straight swipe from the ball to screen point S at speed u (H/s)
  const swipe = (S, u, bend = 0) => {
    const dx = S.x - B.x, dy = S.y - B.y, reach = Math.hypot(dx, dy), len = reach;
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
        const r = flickToShot(swipe(scr(new THREE.Vector3(x, y, 0)), u), cam, size);
        assert.ok(r, `null at ${x},${y}`);
        const err = Math.hypot(r.aim.x - x, r.aim.y - y);
        assert.ok(err < 0.001, `target ${x},${y} u=${u} -> ${r.aim.x.toFixed(2)},${r.aim.y.toFixed(2)} (err ${err.toFixed(2)})`);
        assert.ok(r.speed >= SHOT_SPEED_MIN && r.speed <= SHOT_SPEED_MAX && Math.abs(r.curve) < 0.05);
      }
    }
  });
  test(`speed and rejection ${size.width}x${size.height}`, () => {
    const T = scr(new THREE.Vector3(0, 1, 0));
    const slow = flickToShot(swipe(T, 0.2), cam, size);
    assert.equal(slow, null);
    const down = [{ x: B.x, y: B.y, t: 0 }, { x: B.x, y: B.y + 100, t: 50 }, { x: B.x, y: B.y + 200, t: 100 }];
    assert.equal(flickToShot(down, cam, size), null);
    const a = flickToShot(swipe(T, 1.2), cam, size), b = flickToShot(swipe(T, 3.2), cam, size);
    assert.ok(b.speed > a.speed + 3, `${a.speed} vs ${b.speed}`);
  });
  test(`curved swipe gives curve ${size.width}x${size.height}`, () => {
    const T = scr(new THREE.Vector3(0, 1, 0));
    const r = flickToShot(swipe(T, 1.8, 0.25), cam, size), l = flickToShot(swipe(T, 1.8, -0.25), cam, size);
    assert.ok(Math.abs(r.curve) > 0.3 && r.curve * l.curve < 0, `${r.curve} ${l.curve}`);
  });
}

{
  const { guidePath } = await import('./physics.ts');
  const size = { width: 420, height: 740 };
  const cam = new THREE.PerspectiveCamera(40, size.width / size.height, 0.1, 100);
  cam.position.copy(CAM_HOME.pos); cam.lookAt(CAM_HOME.look); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const p0 = BALL_READY.clone().project(cam);
  const B = { x: (p0.x * 0.5 + 0.5) * size.width, y: (-p0.y * 0.5 + 0.5) * size.height };
  const line = (n, dx, dy, ms) => Array.from({ length: n + 1 }, (_, i) => ({ x: B.x + dx * i / n, y: B.y + dy * i / n, t: 1000 + ms * i / n }));
  test('taps, slow drags and downward drags cancel', () => {
    assert.equal(flickToShot(line(1, 0, -3, 50), cam, size), null);
    assert.equal(flickToShot(line(10, 0, -150, 4000), cam, size), null);
    assert.equal(flickToShot(line(10, 0, 150, 200), cam, size), null);
    assert.equal(flickToShot(line(10, 150, 0, 150), cam, size), null);
    assert.ok(flickToShot(line(10, 150, -30, 150), cam, size), 'shallow swipe to low corner');
  });
  test('long drags, horizontal corrections and held releases keep the same guide and power', () => {
    const s = line(12, 0, -220, 100), drag = new FlickGesture();
    for (const p of s) drag.add(p, size.height);
    const start = drag.shot(cam, size);
    for (let i = 1; i <= 420; i++) {
      const p = { x: B.x + i / 5, y: B.y - 220, t: 1100 + i * 5 };
      s.push(p); drag.add(p, size.height);
      const preview = drag.shot(cam, size);
      const screen = preview.aim.clone().project(cam);
      assert.ok(Math.abs((screen.x + 1) * size.width / 2 - p.x) < 0.01);
      assert.ok(Math.abs((1 - screen.y) * size.height / 2 - p.y) < 0.01);
      assert.equal(preview.speed, start.speed);
    }
    const held = { ...s.at(-1), t: 5000 };
    assert.deepEqual(drag.shot(cam, size), flickToShot([...s, held], cam, size));
    assert.deepEqual(drag.start, s[0]);
  });
  test('the guide stays on the pointer as the camera and throwing hand move', () => {
    const s = line(30, -85, -230, 160);
    const camera = cam.clone();
    for (const offset of [0, 0.2, 0.4]) {
      camera.position.z = cam.position.z - offset;
      camera.lookAt(CAM_HOME.look); camera.updateMatrixWorld();
      const shot = flickToShot(s, camera, size);
      const hand = BALL_READY.clone().add(new THREE.Vector3(offset, offset * 2, 0));
      const g = guidePath(hand, shot);
      assert.ok(g.path[0].equals(hand));
      const screen = g.target.clone().project(camera);
      assert.ok(Math.abs((screen.x + 1) * size.width / 2 - s.at(-1).x) < 1);
      assert.ok(Math.abs((1 - screen.y) * size.height / 2 - s.at(-1).y) < 1);
    }
  });
  test('guidePath reaches the aim point', () => {
    const g = guidePath(BALL_READY, { aim: new THREE.Vector3(1.4, 1.9, 0), speed: 13, curve: 0 });
    assert.ok(g.onTarget && g.corner && g.target.distanceTo(new THREE.Vector3(1.4, 1.9, 0)) < 0.1 && g.path.length > 5);
    const m = guidePath(BALL_READY, { aim: new THREE.Vector3(3.5, 1, 0), speed: 13, curve: 0 });
    assert.ok(!m.onTarget);
  });
}
