import * as THREE from 'three';
import type { Kit } from '../../keepers';

function numberTexture(label: string) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '700 320px Fredoka, "Arial Rounded MT Bold", system-ui, sans-serif';
  x.fillText(label, 128, 128); x.fillText(label, 384, 128); // front half | back half
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.flipY = false;
  return t;
}

const sheenOf = (c: THREE.Color) => { const h = { h: 0, s: 0, l: 0 }; c.getHSL(h); return new THREE.Color().setHSL(h.h, h.s * 0.6, Math.min(0.85, h.l + 0.4)); };

/** Height (0..1) of the cloth surface inside one tile; both coordinates run 0..1 and wrap. */
type Weave = (u: number, v: number) => number;
const TAU = Math.PI * 2;
/** jersey knit: columns of little V stitches, `n` per tile */
const knit = (n: number): Weave => (u, v) => {
  const x = (u * n) % 1, side = x < 0.5 ? x * 2 : 2 - x * 2; // 0 at the column edge, 1 in the middle
  return Math.pow(Math.sin(Math.PI * side), 0.6) * (0.55 + 0.45 * Math.sin(TAU * (v * n - side * 0.5)));
};
/** plain weave: threads going over and under each other */
const plain = (n: number): Weave => (u, v) => {
  const x = u * n, y = v * n, over = (Math.floor(x) + Math.floor(y)) % 2 === 0;
  const a = Math.sin(Math.PI * (x % 1)), b = Math.sin(Math.PI * (y % 1));
  return over ? 0.35 + 0.65 * a : 0.35 + 0.65 * b;
};
/** ribbed knit: the same stitches on `ribs` broad ridges */
const rib = (n: number, ribs: number): Weave => (u, v) => 0.4 * knit(n)(u, v) + 0.6 * Math.pow(0.5 + 0.5 * Math.cos(TAU * u * ribs), 0.7);

/** A tiling cloth texture: tangent-space normal in rgb, height in alpha. Its mipmaps average out to flat, so it fades away with distance. */
function weaveTexture(f: Weave, bump: number, size = 128) {
  const d = new Uint8Array(size * size * 4), h = (i: number, j: number) => f(((i + size) % size) / size, ((j + size) % size) / size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const nx = (h(i - 1, j) - h(i + 1, j)) * bump, ny = (h(i, j - 1) - h(i, j + 1)) * bump, l = Math.hypot(nx, ny, 1), k = (j * size + i) * 4;
    d[k] = (nx / l * 0.5 + 0.5) * 255; d[k + 1] = (ny / l * 0.5 + 0.5) * 255; d[k + 2] = (1 / l * 0.5 + 0.5) * 255; d[k + 3] = h(i, j) * 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

/** Metres covered by one unit of the garment's UVs (tools/keeper/garments.py lays every pattern piece out upright at one scale). */
function metresPerUv(m: THREE.SkinnedMesh) {
  const p = m.geometry.attributes.position, uv = m.geometry.attributes.uv, ix = m.geometry.index;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = ix ? ix.count : p.count; let A = 0, U = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const [i0, i1, i2] = [0, 1, 2].map((k) => (ix ? ix.getX(i + k) : i + k));
    const u = Math.abs((uv.getX(i1) - uv.getX(i0)) * (uv.getY(i2) - uv.getY(i0)) - (uv.getX(i2) - uv.getX(i0)) * (uv.getY(i1) - uv.getY(i0)));
    if (u < 1e-9) continue; // the turned-in hems have no UV area
    a.fromBufferAttribute(p, i0); b.fromBufferAttribute(p, i1).sub(a); c.fromBufferAttribute(p, i2).sub(a);
    A += b.cross(c).length(); U += u;
  }
  // compressed skinned meshes keep their quantisation scale in the inverse bind matrices
  const s = m.skeleton?.boneInverses.length ? new THREE.Vector3().setFromMatrixScale(m.skeleton.boneInverses[0]).x : 1;
  return U > 0 ? Math.sqrt(A / U) * s : 1;
}

interface Cloth { weave: THREE.Texture; /** size of one tile (m) */ tile: number; /** strength of the weave in the normals and in the colour */ k: number; tint: number }
type Shader = Parameters<THREE.Material['onBeforeCompile']>[0];

const BACKLIGHT = THREE.ShaderChunk.lights_pars_begin.replace('light.color = directionalLight.color;',
  'light.color = directionalLight.color * mix(1.0, smoothstep(-0.1, 0.5, dot(directionalLight.direction, normalize(vViewPosition))), vColor.b);');

/**
 * Cloth shading shared by all three garments: the baked folds (normal map + fold shading from the GLB), a tiling weave on top, and
 * stitched hems. The 'kitmask' vertex colour holds distances: g = to the nearest hem, r = to the armhole seam (see write_mask in garments.py).
 * b = depth in the armpit: the rim lights cast no shadows, so without this they shine through the body and light the armpits up blue.
 * `colour` is GLSL that sets `vec3 col`; it can use `hem` and `seam` in metres.
 */
function clothShader(sh: Shader, cloth: Cloth, perUv: number, colour: string) {
  Object.assign(sh.uniforms, { uWeave: { value: cloth.weave }, uRep: { value: perUv / cloth.tile }, uWeaveK: { value: cloth.k }, uTint: { value: cloth.tint } });
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform sampler2D uWeave; uniform float uRep, uWeaveK, uTint;
      float edge(float d) { float w = max(fwidth(d), 1e-5); return smoothstep(-w, w, d); }
      float stitch(float d) { float w = max(fwidth(d), 1e-5); return (1.0 - smoothstep(0.0007, 0.0007 + w, abs(d))) * min(1.0, 0.0014 / w); }`)
    .replace('#include <lights_pars_begin>', BACKLIGHT)
    .replace('#include <color_fragment>', `
      float hem = vColor.g * 0.06, seam = (vColor.r - 0.5) * 0.12; vec3 col = diffuse;
      ${colour}
      #ifdef USE_MAP
        col *= texture2D(map, vMapUv).r * mix(1.0 - uTint, 1.0 + uTint * 0.6, texture2D(uWeave, vMapUv * uRep).a);
      #endif
      diffuseColor.rgb = col;`)
    .replace('#include <normal_fragment_maps>', `
      #ifdef USE_NORMALMAP_TANGENTSPACE
        vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0; mapN.xy *= normalScale;
        vec3 weaveN = texture2D(uWeave, vNormalMapUv * uRep).xyz * 2.0 - 1.0;
        mapN.xy += weaveN.xy * uWeaveK;
        normal = normalize(tbn * mapN);
      #endif`);
}

export interface KitMats { jersey: THREE.Material; shorts: THREE.Material; socks: THREE.Material; setKit(kit: Kit): void; dispose(): void }

/** Team-kit materials: cloth in the team's colours, with a number on the jersey via the second UV set. */
export function buildKitMaterials(root: THREE.Object3D, label = '1'): KitMats {
  const tex = numberTexture(label);
  const uni = {
    uMain: { value: new THREE.Color() }, uSleeve: { value: new THREE.Color() }, uTrim: { value: new THREE.Color() }, uNum: { value: new THREE.Color() },
    uTex: { value: tex },
  };
  const weaves: THREE.Texture[] = [];
  const make = (name: 'jersey' | 'shorts' | 'socks', cloth: Cloth, params: THREE.MeshPhysicalMaterialParameters, colour: string, extra?: (sh: Shader) => void) => {
    const mesh = root.getObjectByName(name) as THREE.SkinnedMesh, src = mesh.material as THREE.MeshStandardMaterial;
    const m = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: src.map, normalMap: src.normalMap, side: THREE.DoubleSide, vertexColors: true, specularIntensity: 0.45, ...params });
    if (src.normalMap) m.normalScale.copy(src.normalScale);
    const perUv = metresPerUv(mesh); weaves.push(cloth.weave);
    m.onBeforeCompile = (sh) => { clothShader(sh, cloth, perUv, colour); extra?.(sh); };
    m.customProgramCacheKey = () => `kit-${name}`;
    return m;
  };
  const jm = root.getObjectByName('jersey') as THREE.SkinnedMesh;
  jm.geometry.setAttribute('numuv', jm.geometry.attributes.uv1);
  const jersey = make('jersey', { weave: weaveTexture(knit(4), 1.6), tile: 0.011, k: 0.42, tint: 0.1 }, { roughness: 0.82, sheen: 0.35, sheenRoughness: 0.55 }, `
      col = mix(uMain, uSleeve, edge(seam)); col = mix(uTrim, col, edge(hem - 0.016));
      if (vNum.x > 0.0 && vNum.x < 1.0 && vNum.y > 0.0 && vNum.y < 1.0 && (vNum.x < 0.5 ? vNz > 0.15 : vNz < -0.15)) col = mix(col, uNum, texture2D(uTex, vNum).r);
      col *= 1.0 - 0.3 * max(stitch(seam), stitch(hem - 0.0175));`, (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 numuv; varying vec2 vNum; varying float vNz;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvNz = objectNormal.z;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNum = numuv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vNum; varying float vNz; uniform vec3 uMain, uSleeve, uTrim, uNum; uniform sampler2D uTex;');
  });
  const shorts = make('shorts', { weave: weaveTexture(plain(8), 1.3), tile: 0.012, k: 0.3, tint: 0.12 }, { roughness: 0.72, sheen: 0.5, sheenRoughness: 0.5 },
    'col *= 1.0 - 0.35 * stitch(hem - 0.018);');
  const socks = make('socks', { weave: weaveTexture(rib(4, 2), 2.2), tile: 0.012, k: 0.5, tint: 0.16 }, { roughness: 0.9, sheen: 0.45, sheenRoughness: 0.6 },
    'col *= 1.0 - 0.2 * stitch(hem - 0.044);');
  return {
    jersey, shorts, socks,
    setKit(kit) {
      uni.uMain.value.set(kit.jersey); uni.uSleeve.value.set(kit.sleeve);
      const clean = (c: string) => (c.startsWith('rgba') ? '#ffffff' : c);
      uni.uTrim.value.set(clean(kit.trim ?? kit.number)); uni.uNum.value.set(clean(kit.number));
      jersey.sheenColor.copy(sheenOf(uni.uMain.value));
      shorts.color.set(kit.shorts); shorts.sheenColor.copy(sheenOf(new THREE.Color(kit.shorts))).multiplyScalar(0.5);
      socks.color.set(kit.socks ?? kit.sleeve); socks.sheenColor.copy(sheenOf(socks.color));
    },
    dispose() { tex.dispose(); weaves.forEach((w) => w.dispose()); jersey.dispose(); shorts.dispose(); socks.dispose(); },
  };
}
