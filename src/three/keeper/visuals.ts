import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Kit } from '../../keepers';
import { D, type Skeleton } from './skeleton';
import { Q, at, ellipsoid, scaleGeo, hairGeo, headGeo, limbGeo, merge, mouthPatchGeo, profileGeo, taper } from './geo';

/** Face parameters (all springed by the animation system). */
export interface FaceParams {
  lidL: number; lidR: number; // upper lid openness 0 closed .. 1 wide
  squint: number; // lower lid raise 0..1
  browL: number; browR: number; // -1 low .. 1 high
  tiltL: number; tiltR: number; // -1 angry (inner down) .. 1 worried (inner up)
  open: number; smile: number; round: number; tongue: number; // mouth
  blush: number;
  sneer: number; // nose wrinkle (roar, disgust); only Anna uses it
}
export const FACE_KEYS: (keyof FaceParams)[] = ['lidL', 'lidR', 'squint', 'browL', 'browR', 'tiltL', 'tiltR', 'open', 'smile', 'round', 'tongue', 'blush', 'sneer'];

export interface Visuals {
  setKit(kit: Kit): void;
  setFace(f: FaceParams, eyeYaw: number, eyePitch: number): void;
  setFists(left: number, right: number): void;
  dispose(): void;
}

const SKIN = '#ecc39b';
const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, shadow = true) => {
  const m = new THREE.Mesh(geo, mat); m.castShadow = shadow; m.receiveShadow = true; parent.add(m); return m;
};

function weaveTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d')!; x.fillStyle = '#808080'; x.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 64; i += 4) for (let j = 0; j < 64; j += 4) { x.fillStyle = ((i + j) / 4) % 2 ? '#a0a0a0' : '#606060'; x.fillRect(i, j, 4, 4); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(24, 10); return t;
}

const TORSO: [number, number][] = [[0.166, -0.3], [0.169, -0.27], [0.156, -0.18], [0.149, -0.08], [0.163, 0.02], [0.183, 0.11], [0.197, 0.18], [0.186, 0.23], [0.13, 0.268], [0.07, 0.293], [0.02, 0.306]];
const TORSO_SX = 1.15, TORSO_SZ = 0.74;

function vOfY(y: number) {
  const pts = new THREE.SplineCurve(TORSO.map(([r, yy]) => new THREE.Vector2(r, yy))).getPoints(90);
  let best = 0; pts.forEach((p, i) => { if (Math.abs(p.y - y) < Math.abs(pts[best].y - y)) best = i; });
  return best / (pts.length - 1);
}

function drawJersey(c: HTMLCanvasElement, kit: Kit) {
  const W = c.width, H = c.height, x = c.getContext('2d')!;
  x.fillStyle = kit.jersey; x.fillRect(0, 0, W, H);
  if (kit.stripe) { x.fillStyle = kit.stripe; for (let i = 0; i < 12; i += 2) x.fillRect(((i + 0.5) / 12) * W, 0, W / 24, H); }
  // side panels (under the arms) in the sleeve colour
  x.fillStyle = kit.sleeve; for (const u of [0.25, 0.75]) x.fillRect((u - 0.03) * W, 0, 0.06 * W, H * 0.72);
  // hem + collar trim
  const trim = kit.edge ?? kit.sleeve;
  x.fillStyle = trim; x.fillRect(0, H * (1 - vOfY(-0.27)), W, H * 0.02);
  x.fillStyle = kit.sleeve; x.fillRect(0, 0, W, H * (1 - vOfY(0.262)));
  // the big number, front (u=0) and back (u=.5)
  const vc = 1 - vOfY(0.09);
  x.fillStyle = kit.number; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `700 ${H * 0.5}px Fredoka, "Arial Rounded MT Bold", system-ui, sans-serif`;
  for (const u of [0, 0.5, 1]) {
    x.save(); x.translate(u * W, H * vc); x.scale(0.75, 1);
    if (kit.edge && kit.number !== kit.jersey) { x.strokeStyle = kit.jersey === '#ffd200' ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,0)'; }
    x.fillText('1', 0, 0); x.restore();
  }
}

export function eyeGeo(r: number, bias = 1) {
  const parts: [THREE.BufferGeometry, THREE.Color][] = [];
  const cap = (ang: number, grow: number, col: string) => { const g = new THREE.SphereGeometry(r * (1 + (grow - 1) * bias), 40, 20, 0, Math.PI * 2, 0, ang).rotateX(Math.PI / 2); parts.push([g, new THREE.Color(col)]); };
  parts.push([new THREE.SphereGeometry(r, 40, 28), new THREE.Color('#f7f4ee')]);
  cap(0.66, 1.004, '#4a2a12'); cap(0.56, 1.007, '#8b5a2b'); cap(0.27, 1.01, '#08080a');
  const gs = parts.map(([g, c]) => {
    g.deleteAttribute('uv'); const n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
  });
  return mergeGeometries(gs, false)!;
}

export function buildVisuals(sk: Skeleton, kit0: Kit, quality: 'low' | 'medium' | 'high' = 'high'): Visuals {
  Q.f = quality === 'low' ? 0.55 : quality === 'medium' ? 0.8 : 1;
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(o: T) => (disposables.push(o), o);
  const phys = (color: string, o: THREE.MeshPhysicalMaterialParameters = {}) => track(new THREE.MeshPhysicalMaterial({ color, roughness: 0.7, sheen: 1, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff'), ...o }));

  const weave = track(weaveTexture());
  const jerseyCanvas = document.createElement('canvas'); jerseyCanvas.width = 1024; jerseyCanvas.height = 512;
  const jerseyTex = track(new THREE.CanvasTexture(jerseyCanvas)); jerseyTex.colorSpace = THREE.SRGBColorSpace; jerseyTex.anisotropy = 8; jerseyTex.wrapS = THREE.RepeatWrapping;
  const mJersey = phys('#ffffff', { map: jerseyTex, bumpMap: weave, bumpScale: 0.35, roughness: 0.78 });
  // one vertex-coloured material for skin, sleeves, shorts, socks, shoes: fewer draw calls
  const mBody = phys('#ffffff', { vertexColors: true, roughness: 0.58, sheen: 0.7, sheenColor: new THREE.Color('#ffd9c4'), sheenRoughness: 0.4, side: THREE.DoubleSide });
  const mHair = phys('#5a3a1e', { roughness: 0.55, sheen: 0.8, sheenRoughness: 0.35, clearcoat: 0.25, clearcoatRoughness: 0.5 });
  const mBrow = phys('#3a2412', { roughness: 0.6 });
  const mEye = track(new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03 }));
  const mLid = phys(SKIN, { roughness: 0.55, sheen: 0.7, sheenColor: new THREE.Color('#ffd9c4'), sheenRoughness: 0.4 });
  const mSpark = track(new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }));
  const mouthCanvas = document.createElement('canvas'); mouthCanvas.width = 320; mouthCanvas.height = 192;
  const mouthTex = track(new THREE.CanvasTexture(mouthCanvas)); mouthTex.colorSpace = THREE.SRGBColorSpace; mouthTex.anisotropy = 4;
  const mMouth = track(new THREE.MeshStandardMaterial({ map: mouthTex, transparent: true, roughness: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }));

  const geos: THREE.BufferGeometry[] = [];
  const G = <T extends THREE.BufferGeometry>(g: T) => (geos.push(g), g);

  // ---- vertex-coloured buckets: all static parts of a joint become ONE mesh ----
  interface Bucket { parts: { g: THREE.BufferGeometry; key: string }[]; joint: THREE.Object3D; shadow: boolean }
  const buckets = new Map<THREE.Object3D, Bucket>();
  const P = (joint: THREE.Object3D, geo: THREE.BufferGeometry, key: string, x = 0, y = 0, z = 0, shadow = true) => {
    let b = buckets.get(joint); if (!b) { b = { parts: [], joint, shadow }; buckets.set(joint, b); }
    if (x || y || z) at(geo, x, y, z);
    b.parts.push({ g: geo, key });
  };
  const built: { attr: THREE.BufferAttribute; zones: { start: number; count: number; key: string }[] }[] = [];
  const flush = () => {
    buckets.forEach((b) => {
      const zones: { start: number; count: number; key: string }[] = []; let n = 0;
      for (const p of b.parts) { const c = p.g.attributes.position.count; zones.push({ start: n, count: c, key: p.key }); n += c; }
      const geo = G(merge(b.parts.map((p) => p.g)));
      const attr = new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3); geo.setAttribute('color', attr);
      built.push({ attr, zones });
      mesh(geo, b.joint === sk.chest ? mJersey : mBody, b.joint, b.shadow);
    });
  };

  P(sk.head, headGeo(), 'skin');
  P(sk.head, ellipsoid(0.021, 0.019, 0.02, 20, 14), 'skin', 0, 0.112, 0.136);
  for (const s of [-1, 1]) P(sk.head, ellipsoid(0.017, 0.033, 0.022, 20, 14), 'skin', s * 0.118, 0.14, 0);
  // ---- torso, pelvis ----
  const torso = profileGeo(TORSO, TORSO_SX, TORSO_SZ, 72, 90);
  mesh(G(torso), mJersey, sk.chest);
  P(sk.pelvis, profileGeo([[0.02, -0.15], [0.11, -0.135], [0.18, -0.09], [0.19, -0.02], [0.176, 0.05], [0.168, 0.095]], 1.12, 0.82, 64, 60), 'shorts');
  P(sk.pelvis, new THREE.TorusGeometry(0.17, 0.007, 8, 48).rotateX(Math.PI / 2).scale(1.12, 1, 0.82), 'trim', 0, 0.092, 0);
  for (const s of [-1, 1]) P(sk.pelvis, ellipsoid(0.098, 0.095, 0.095, 36, 24), 'shorts', s * 0.072, -0.06, -0.068);
  // trapezius + neck go with the head (rigid enough) so there is no seam
  P(sk.head, limbGeo(0.2, taper(0.058, 0.052), 24, 4), 'skin', 0, 0.015, 0);
  P(sk.head, ellipsoid(0.09, 0.05, 0.08, 24, 14), 'jerseyc', 0, -0.17, -0.005);

  // ---- arms: deltoid cap, biceps, tapered forearm, fisted or open hands ----
  const hands: THREE.Mesh[][] = [];
  [-1, 1].forEach((s, i) => {
    const sh = sk.sh[i];
    P(sh, ellipsoid(0.088, 0.092, 0.085, 28, 18), 'sleeve', s * 0.012, 0.0, 0);
    P(sh, profileGeo([[0.073, -0.205], [0.073, -0.12], [0.078, -0.04], [0.08, 0.02], [0.058, 0.07], [0.02, 0.085]], 1, 1, 36, 30), 'sleeve');
    P(sh, new THREE.TorusGeometry(0.073, 0.005, 8, 36).rotateX(Math.PI / 2), 'trim', 0, -0.205, 0);
    P(sh, limbGeo(D.upper, taper(0.056, 0.047, 0.011, 0.32), 24, 14), 'skin');
    P(sk.el[i], limbGeo(D.fore, taper(0.05, 0.033, 0.01, 0.2), 24, 14), 'skin');
    const open = mesh(G(handGeo(s)), mBody, sk.wr[i], false), fist = mesh(G(fistGeo(s)), mBody, sk.wr[i], false);
    for (const m of [open, fist]) { const g = m.geometry, n = g.attributes.position.count; g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3)); built.push({ attr: g.attributes.color as THREE.BufferAttribute, zones: [{ start: 0, count: n, key: 'skin' }] }); }
    fist.visible = false; hands.push([open, fist]);
  });

  // ---- legs: shorts that flare from the hip, quad/calf volume, socks, pads, chunky shoes ----
  [-1, 1].forEach((s, i) => {
    P(sk.hip[i], ellipsoid(0.112, 0.11, 0.112, 28, 18), 'shorts');
    P(sk.hip[i], profileGeo([[0.122, -0.2], [0.119, -0.13], [0.116, -0.03], [0.113, 0.06]], 1, 1, 40, 20), 'shorts');
    P(sk.hip[i], limbGeo(D.thigh, taper(0.098, 0.068, 0.008, 0.3), 28, 14), 'skin');
    P(sk.kn[i], ellipsoid(0.062, 0.056, 0.042, 28, 16), 'pad', 0, -0.01, 0.04);
    P(sk.kn[i], limbGeo(D.shin - 0.07, taper(0.068, 0.043, 0.016, 0.3), 28, 14), 'sock', 0, -0.04, 0);
    P(sk.kn[i], new THREE.TorusGeometry(0.066, 0.008, 8, 36).rotateX(Math.PI / 2), 'trim', 0, -0.15, 0);
    P(sk.an[i], shoeUpper(s), 'shoe');
    P(sk.an[i], ellipsoid(0.06, 0.017, 0.155, 36, 14), 'sole', 0, -0.074, 0.066);
  });
  flush();
  const shadowOff = new Set<THREE.Object3D>([sk.el[0], sk.el[1], sk.kn[0], sk.kn[1]]);
  shadowOff.forEach((j) => j.children.forEach((c) => { if ((c as THREE.Mesh).isMesh) c.castShadow = false; }));

  // ---- head ----
  mesh(G(hairGeo()), mHair, sk.head);
  mesh(G(mouthPatchGeo()), mMouth, sk.head, false);

  const R = 0.036, eyes: { ball: THREE.Group; up: THREE.Group; lo: THREE.Group }[] = [];
  const sparks: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    const eg = new THREE.Group(); eg.position.set(s * 0.057, 0.148, 0.096); sk.head.add(eg);
    const ball = new THREE.Group(); eg.add(ball); mesh(G(eyeGeo(R)), mEye, ball, false);
    sparks.push(at(new THREE.SphereGeometry(0.0062, 12, 8), s * 0.057 - 0.0085, 0.148 + 0.0105, 0.096 + R * 1.005), at(new THREE.SphereGeometry(0.0028, 10, 6), s * 0.057 + 0.009, 0.148 - 0.009, 0.096 + R));
    const lidG = G(new THREE.SphereGeometry(R * 1.14, Math.round(36 * Math.max(0.6, Q.f)), 14, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2));
    const up = new THREE.Group(), lo = new THREE.Group(); eg.add(up, lo);
    mesh(lidG, mLid, up, false); mesh(lidG, mLid, lo, false);
    eyes.push({ ball, up, lo });
  }
  sparks.forEach((g) => g.deleteAttribute('uv'));
  mesh(G(mergeGeometries(sparks, false)!), mSpark, sk.head, false);
  const brows: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const bg = new THREE.Group(); sk.head.add(bg);
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(-0.034, -0.004, 0), new THREE.Vector3(-0.012, 0.005, 0), new THREE.Vector3(0.016, 0.006, 0), new THREE.Vector3(0.036, -0.003, 0)]);
    const tube = G(new THREE.TubeGeometry(curve, 14, 0.0072, 10, false));
    const e1 = G(at(new THREE.SphereGeometry(0.0072, 10, 8), -0.034, -0.004, 0)), e2 = G(at(new THREE.SphereGeometry(0.0072, 10, 8), 0.036, -0.003, 0));
    for (const g of [tube, e1, e2]) { g.deleteAttribute('uv'); }
    const bm = mesh(G(mergeGeometries([tube, e1, e2], false)!), mBrow, bg, false); bm.scale.set(s, 1, 1);
    brows.push(bg);
  }

  // ---- dynamic face update ----
  let lastKey = '';
  function setFace(f: FaceParams, yaw: number, pitch: number) {
    [f.lidL, f.lidR].forEach((u, i) => {
      const e = eyes[i];
      e.ball.rotation.set(-pitch * 0.9, yaw * 0.9, 0);
      e.up.rotation.x = -THREE.MathUtils.lerp(0.3, 2.75, THREE.MathUtils.clamp(u, 0, 1.15));
      e.lo.rotation.x = THREE.MathUtils.lerp(2.25, 1.5, f.squint) + (1 - Math.min(1, u * 1.8)) * 0.5;
    });
    brows.forEach((b, i) => {
      const s = i === 0 ? -1 : 1, up = i === 0 ? f.browL : f.browR, tilt = i === 0 ? f.tiltL : f.tiltR;
      b.position.set(s * 0.054, 0.205 + up * 0.014 - 0.002 * Math.abs(tilt), 0.121 - up * 0.004);
      b.rotation.set(-0.5, s * -0.06, s * -tilt * 0.45);
    });
    const key = [f.open, f.smile, f.round, f.tongue, f.blush].map((v) => Math.round(v * 80)).join(',');
    if (key !== lastKey) { lastKey = key; drawMouth(mouthCanvas, f); mouthTex.needsUpdate = true; }
  }

  function setKit(kit: Kit) {
    drawJersey(jerseyCanvas, kit); jerseyTex.needsUpdate = true;
    const col = (c: string) => new THREE.Color(c);
    const lum = (c: string) => { const h = { h: 0, s: 0, l: 0 }; col(c).getHSL(h); return h.l; };
    const trim = kit.edge ? col(kit.edge.startsWith('rgba') ? '#ffffff' : kit.edge) : kit.jersey === kit.sleeve ? col(kit.shorts).lerp(col('#ffffff'), 0.55) : col(kit.sleeve);
    if (kit.jersey.toLowerCase() === '#ffffff') trim.set(kit.shorts);
    const C: Record<string, THREE.Color> = {
      skin: col(SKIN), sleeve: col(kit.sleeve), shorts: col(kit.shorts), sock: col(kit.jersey), jerseyc: col(kit.jersey), trim,
      pad: col(kit.shorts).lerp(col('#000000'), 0.35), shoe: col(kit.shorts).lerp(col('#ffffff'), lum(kit.shorts) < 0.25 ? 0.1 : 0), sole: col('#fafafa'),
    };
    for (const b of built) { for (const z of b.zones) { const c = C[z.key] ?? C.skin; for (let v = z.start; v < z.start + z.count; v++) b.attr.setXYZ(v, c.r, c.g, c.b); } b.attr.needsUpdate = true; }
    mHair.color.set(kit.hair); mBrow.color.set(kit.hair).multiplyScalar(0.55);
    const hs = { h: 0, s: 0, l: 0 }; col(kit.hair).getHSL(hs); mHair.sheenColor.setHSL(hs.h, hs.s * 0.6, Math.min(0.85, hs.l + 0.4));
  }
  setKit(kit0);
  drawMouth(mouthCanvas, { lidL: 1, lidR: 1, squint: 0, browL: 0, browR: 0, tiltL: 0, tiltR: 0, open: 0, smile: 0.4, round: 0, tongue: 0, blush: 0, sneer: 0 }); mouthTex.needsUpdate = true;
  void mesh;

  return {
    setKit, setFace,
    setFists(a: number, b: number) { hands[0][0].visible = a < 0.5; hands[0][1].visible = a >= 0.5; hands[1][0].visible = b < 0.5; hands[1][1].visible = b >= 0.5; },
    dispose() { geos.forEach((g) => g.dispose()); disposables.forEach((d) => d.dispose()); },
  };
}

function shoeUpper(s: number) {
  const parts = [
    at(ellipsoid(0.052, 0.045, 0.125, 32, 20), 0, -0.043, 0.1),
    at(ellipsoid(0.05, 0.062, 0.07, 28, 18), 0, -0.032, -0.035),
    at(ellipsoid(0.05, 0.05, 0.06, 24, 16), 0, 0.0, -0.01),
    at(ellipsoid(0.012, 0.02, 0.07, 16, 10), s * 0.04, -0.04, 0.04),
  ];
  return merge(parts);
}

function handGeo(s: number) {
  const parts: THREE.BufferGeometry[] = [at(ellipsoid(0.05, 0.056, 0.024, 28, 20), 0, -0.056, 0)];
  const fl = [0.058, 0.072, 0.066, 0.052], fx = [-0.031, -0.0105, 0.0105, 0.031];
  fx.forEach((x, k) => {
    const fan = (k - 1.5) * 0.13;
    parts.push(at(limbGeo(fl[k], taper(0.0125, 0.0105), 12, 4), x * s, -0.09, 0.002, -0.08, 0, fan * s));
  });
  parts.push(at(limbGeo(0.05, taper(0.0145, 0.0115), 12, 4), s * 0.046, -0.045, 0.014, -0.1, 0, s * 0.95));
  return scaleGeo(merge(parts), 1.08, 1.08, 1.08);
}

function fistGeo(s: number) {
  const parts: THREE.BufferGeometry[] = [
    at(ellipsoid(0.05, 0.052, 0.036, 28, 20), 0, -0.058, -0.004),
    at(ellipsoid(0.05, 0.03, 0.03, 24, 16), 0, -0.098, 0.022),
    at(limbGeo(0.05, taper(0.014, 0.012), 12, 4), s * 0.03, -0.075, 0.045, 0, 0, s * -1.45),
  ];
  return scaleGeo(merge(parts), 1.08, 1.08, 1.08);
}

function drawMouth(c: HTMLCanvasElement, f: FaceParams) {
  const W = c.width, H = c.height, x = c.getContext('2d')!;
  x.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H * 0.5, s = W * 0.215;
  // cheeks
  if (f.blush > 0.01) for (const sx of [-1, 1]) { const g = x.createRadialGradient(cx + sx * W * 0.36, cy - H * 0.14, 2, cx + sx * W * 0.36, cy - H * 0.14, W * 0.1); g.addColorStop(0, `rgba(240,100,100,${0.5 * f.blush})`); g.addColorStop(1, 'rgba(240,100,100,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H); }
  const O = f.round, open = f.open;
  const w = s * (0.62 + 0.2 * Math.max(0, f.smile) - 0.12 * Math.max(0, -f.smile) + 0.14 * open) * (1 - 0.5 * O);
  const lift = f.smile * s * 0.3 * (1 - O);
  const h = Math.max(open * s * 1.05, O * s * 0.72);
  x.lineJoin = 'round'; x.lineCap = 'round';
  const lip = '#b3424e', inner = '#4a0c16';
  if (h < s * 0.07 && f.tongue < 0.05) {
    x.strokeStyle = '#8c3a3a'; x.lineWidth = s * 0.1;
    x.beginPath(); x.moveTo(cx - w, cy - lift); x.quadraticCurveTo(cx, cy + lift * 1.7 + s * 0.04, cx + w, cy - lift); x.stroke();
  } else {
    const topY = cy - h * 0.25, topCtl = topY - (O > 0.2 ? h * 0.35 : Math.max(0, f.smile) * s * 0.06 - lift * 0.4);
    x.beginPath(); x.moveTo(cx - w, cy - lift);
    x.quadraticCurveTo(cx, topCtl * 2 - topY - (cy - lift) * 0 + (cy - lift - topY) * 0 - 0, cx + w, cy - lift);
    x.bezierCurveTo(cx + w * (0.9 - 0.3 * O), cy - lift + h * 1.25, cx - w * (0.9 - 0.3 * O), cy - lift + h * 1.25, cx - w, cy - lift);
    x.closePath();
    x.save(); x.fillStyle = inner; x.fill(); x.clip();
    if (open > 0.12 && f.smile > -0.3 && O < 0.4) { x.fillStyle = '#fbf8f2'; x.fillRect(cx - w * 0.9, cy - lift - s * 0.2, w * 1.8, Math.min(h * 0.38, s * 0.28) + s * 0.2); }
    x.fillStyle = '#e8687a'; x.beginPath(); x.ellipse(cx, cy - lift + h * 0.95, w * 0.62, h * 0.5 + s * 0.05, 0, 0, Math.PI * 2); x.fill();
    x.restore();
    x.strokeStyle = lip; x.lineWidth = s * 0.1; x.stroke();
  }
  if (f.tongue > 0.02) {
    const L = f.tongue * s * 1.2, tw = s * 0.34, ty = cy - lift + (h > s * 0.1 ? h * 0.75 : s * 0.03);
    x.fillStyle = '#ee6b80'; x.strokeStyle = '#b43d55'; x.lineWidth = s * 0.05;
    x.beginPath(); x.moveTo(cx - tw, ty); x.lineTo(cx - tw, ty + L - tw); x.arc(cx, ty + L - tw, tw, Math.PI, 0, true); x.lineTo(cx + tw, ty); x.closePath(); x.fill(); x.stroke();
    x.strokeStyle = '#c9506a'; x.lineWidth = s * 0.045; x.beginPath(); x.moveTo(cx, ty + s * 0.05); x.lineTo(cx, ty + L * 0.7); x.stroke();
  }
}
