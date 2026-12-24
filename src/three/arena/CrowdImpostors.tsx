import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { STANDS, SEAT, rowPos } from './layout';
import { GLSL_PALETTE, inZone, type PeopleZone } from './CrowdPeople';
import type { CrowdU } from './Crowd';
import { moment } from './fx';

/**
 * Far-row spectators as Y-locked billboards cut from the same crowd.glb people: each variant is rendered once at load into an atlas
 * (seated + cheer pose; mask colours RGB+A and a baked light term), then ONE instanced draw recolours it per instance like the hero people.
 */
const TW = 128, TH = 256;
export interface Atlas { mask: THREE.Texture; light: THREE.Texture; n: number; halfW: number; y0: number; y1: number; dispose(): void }

export function buildAtlas(gl: THREE.WebGLRenderer, variants: THREE.BufferGeometry[]): Atlas {
  const n = variants.length;
  const poses = variants.map((g) => {
    const cheer = g.clone(), p = cheer.attributes.position as THREE.BufferAttribute, d = g.attributes.aCheerD as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + d.getX(i), p.getY(i) + d.getY(i), p.getZ(i) + d.getZ(i));
    cheer.computeVertexNormals();
    return [g, cheer];
  });
  const box = new THREE.Box3();
  for (const [a, b] of poses) { a.computeBoundingBox(); b.computeBoundingBox(); box.union(a.boundingBox!).union(b.boundingBox!); }
  const halfW = Math.max(Math.abs(box.min.x), box.max.x) * 1.04, y0 = box.min.y - 0.02, y1 = box.max.y + 0.02;
  const cam = new THREE.OrthographicCamera(-halfW, halfW, y1, y0, 0.1, 20); cam.position.set(0, 0, 8); cam.lookAt(0, 0, 0);

  const mk = () => new THREE.WebGLRenderTarget(TW * n, TH * 2, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const rtMask = mk(), rtLight = mk();
  const mats = [new THREE.MeshBasicMaterial({ vertexColors: true }), new THREE.MeshLambertMaterial({ color: 0xffffff })];
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight(0xffffff, 2.6); key.position.set(0.5, 2.5, 3); // from above-front, like the rigs
  const rim = new THREE.DirectionalLight(0xffffff, 0.9); rim.position.set(-1, 1, -2);
  scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0x8890a0, 1.1));
  const mesh = new THREE.Mesh(poses[0][0], mats[0]); scene.add(mesh);

  const prevRT = gl.getRenderTarget(), prevAuto = gl.autoClear, prevCol = gl.getClearColor(new THREE.Color()), prevA = gl.getClearAlpha();
  gl.autoClear = false; gl.setClearColor(0x000000, 0);
  [rtMask, rtLight].forEach((rt, pass) => {
    mesh.material = mats[pass]; rt.scissorTest = false;
    gl.setRenderTarget(rt); gl.clear();
    rt.viewport.set(0, 0, TW * n, TH * 2); // clear whole target, then tile-wise
    poses.forEach((pp, vi) => pp.forEach((g, pose) => {
      mesh.geometry = g; rt.viewport.set(vi * TW, pose * TH, TW, TH);
      gl.setRenderTarget(rt); gl.render(scene, cam);
    }));
  });
  gl.setRenderTarget(prevRT); gl.autoClear = prevAuto; gl.setClearColor(prevCol, prevA);
  poses.forEach(([, c]) => c.dispose()); mats.forEach((m) => m.dispose());
  return { mask: rtMask.texture, light: rtLight.texture, n, halfW, y0, y1, dispose() { rtMask.dispose(); rtLight.dispose(); } };
}

const hash = (k: number) => { k = Math.imul(k ^ (k >>> 15), 0x2c1b3c6d); k = Math.imul(k ^ (k >>> 12), 0x297a2d39); return ((k ^ (k >>> 15)) >>> 0) / 4294967296; };

export function buildImpostors(atlas: Atlas, fill: number, hero: PeopleZone | null, u: CrowdU, shirt: (stand: string, x: number, r: number, i: number, c: THREE.Color) => void) {
  const mats: THREE.Matrix4[] = [], cols: number[] = [], rnd: number[] = [], vr: number[] = [];
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(), c = new THREE.Color();
  let id = 1;
  for (const s of STANDS) {
    const n = Math.floor((s.b - s.a) / SEAT);
    for (let r = 0; r < s.rows; r++) for (let i = 0; i < n; i++) {
      id++;
      if (hash(id * 7 + 3) > fill) continue;
      rowPos(s, r, s.a + SEAT * (i + 0.5) + (hash(id) - 0.5) * 0.1, v);
      if (inZone(hero, s, r, v.x)) continue;
      mats.push(new THREE.Matrix4().compose(v, q, one.setScalar(0.92 + hash(id + 11) * 0.2)));
      shirt(s.id, v.x, r, i, c); cols.push(c.r, c.g, c.b);
      rnd.push(hash(id + 1), hash(id + 2), hash(id + 3), hash(id + 4)); vr.push((hash(id + 21) * atlas.n) | 0);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aShirt', new THREE.InstancedBufferAttribute(new Float32Array(cols), 3));
  g.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(rnd), 4));
  g.setAttribute('aVar', new THREE.InstancedBufferAttribute(new Float32Array(vr), 1));
  const mat = new THREE.ShaderMaterial({
    fog: true, side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uMask: { value: null }, uLight: { value: null }, uQuad: { value: new THREE.Vector4(atlas.halfW, atlas.y0, atlas.y1, atlas.n) }, uAmb: { value: 1.1 }, uKey: { value: 1.3 }, uDim: { value: 0 } }]),
    vertexShader: `attribute vec3 aShirt; attribute vec4 aRand; attribute float aVar;
      uniform vec4 uQuad; uniform float uTime, uTension; uniform vec4 uJump, uSave; uniform vec3 uOoh;
      varying vec2 vUv; varying vec3 vShirt, vSkin, vHair; varying float vK;
      ${GLSL_PALETTE}
      #include <fog_pars_vertex>
      void main(){
        vec3 ip = instanceMatrix[3].xyz; float sc = length(instanceMatrix[0].xyz);
        float ph = aRand.x * 6.2831853, tens = uTension;
        float bob = sin(uTime * (2.2 + tens * 3.0) + ph) * (0.008 + 0.03 * tens * tens);
        float lt = uTime - uJump.x - length(ip.xz) * 0.045 - aRand.x * 0.3;
        float env = (lt > 0.0 && lt < uJump.y) ? sin(3.14159 * lt / uJump.y) : 0.0;
        float hop = env * uJump.z * abs(sin(lt * (9.0 + aRand.z * 4.0) + ph));
        float ls = uTime - uSave.x - aRand.x * 0.4;
        float envS = (ls > 0.0 && ls < uSave.y && ip.x * uSave.w > 0.0) ? sin(3.14159 * ls / uSave.y) : 0.0;
        hop += envS * uSave.z * abs(sin(ls * 8.0 + ph));
        float lo = uTime - uOoh.x - aRand.x * 0.25;
        float lean = (lo > 0.0 && lo < uOoh.y) ? sin(3.14159 * lo / uOoh.y) * uOoh.z : 0.0;
        float cheer = max(max(env, envS), smoothstep(aRand.w, aRand.w + 0.12, tens) * (0.6 + 0.4 * sin(uTime * 5.0 + ph)));
        float pose = cheer > 0.3 ? 1.0 : 0.0;
        vec2 a = position.xy;
        vec3 toCam = cameraPosition - ip; toCam.y = 0.0;
        vec3 right = vec3(toCam.z, 0.0, -toCam.x); float rl = length(right); right = rl > 1e-4 ? right / rl : vec3(1.0, 0.0, 0.0);
        float y = mix(uQuad.y, uQuad.z, a.y), x = (a.x - 0.5) * 2.0 * uQuad.x;
        x += (sin(uTime * 1.7 + ph) * 0.02 + lean * 0.5) * clamp(y + 0.4, 0.0, 2.0) * 0.5 + sin(uTime * 9.0 + ph) * 0.03 * cheer * max(y, 0.0) * 0.5; // sway, ooh lean, arm wave
        vec3 wp = ip + right * x * sc + vec3(0.0, (y * sc) + bob + hop, 0.0);
        vUv = vec2((aVar + a.x) / uQuad.w, (pose + a.y) * 0.5);
        vShirt = aShirt; vSkin = skinTone(aRand.y) * 0.7; vHair = hairTone(aRand.y);
        float calm = 1.0 - 0.4 * (1.0 - smoothstep(2.0, 7.0, abs(ip.x))) * (1.0 - smoothstep(-1.0, 0.0, ip.z));
        vK = 0.95 * (aRand.w > 0.95 ? 2.2 : 1.0) * calm * (1.0 - 0.5 * smoothstep(0.8, 8.0, ip.y));
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform sampler2D uMask, uLight; uniform float uAmb, uKey, uDim;
      varying vec2 vUv; varying vec3 vShirt, vSkin, vHair; varying float vK;
      #include <fog_pars_fragment>
      void main(){
        vec4 m = texture2D(uMask, vUv); if (m.a < 0.5) discard;
        vec3 mk = m.rgb / max(m.a, 0.001);
        float L = texture2D(uLight, vUv).r;
        float rest = clamp(1.0 - mk.r - mk.g - mk.b, 0.0, 1.0);
        vec3 col = (vShirt * mk.r + vSkin * mk.g + vHair * mk.b + vec3(0.05, 0.07, 0.13) * rest) * vK * (uAmb + uKey * L) * (1.0 - 0.16 * uDim);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  mat.uniforms.uMask.value = atlas.mask; mat.uniforms.uLight.value = atlas.light;
  Object.assign(mat.uniforms, { uTime: u.uTime, uTension: u.uTension, uJump: u.uJump, uSave: u.uSave, uOoh: u.uOoh });
  const mesh = new THREE.InstancedMesh(g, mat, mats.length);
  mats.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.frustumCulled = false; mesh.layers.set(1);
  return mesh;
}

export function Impostors({ atlas, fill, hero, u, shirt }: { atlas: Atlas; fill: number; hero: PeopleZone | null; u: CrowdU; shirt: Parameters<typeof buildImpostors>[4] }) {
  const mesh = useMemo(() => buildImpostors(atlas, fill, hero, u, shirt), [atlas, fill, hero?.rows, hero?.halfWidth, u, shirt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.dispose(); }, [mesh]);
  useFrame(() => { (mesh.material as THREE.ShaderMaterial).uniforms.uDim.value = moment.dim; });
  return <primitive object={mesh} />;
}
