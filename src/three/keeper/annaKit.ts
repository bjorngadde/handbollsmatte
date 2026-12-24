import * as THREE from 'three';
import type { Kit } from '../../keepers';


export interface AnnaMats {
  sway: { value: THREE.Vector3 };
  setKit(kit: Kit): void;
  dispose(): void;
}

function numberTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '700 320px Fredoka, "Arial Rounded MT Bold", system-ui, sans-serif';
  x.fillText('1', 128, 128); x.fillText('1', 384, 128); // front half | back half
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.flipY = false;
  return t;
}

/** Re-material the skinned meshes: kit colours from vertex masks (jersey), plain colours for shorts/socks, alpha-tested hair. */
export function buildAnnaMaterials(root: THREE.Object3D): AnnaMats {
  const tex = numberTexture();
  const uni = {
    uMain: { value: new THREE.Color() }, uSleeve: { value: new THREE.Color() }, uTrim: { value: new THREE.Color() }, uNum: { value: new THREE.Color() },
    uTex: { value: tex },
  };
  const owned: { dispose(): void }[] = [tex];
  const jm = root.getObjectByName('jersey') as THREE.SkinnedMesh;
  jm.geometry.setAttribute('numuv', jm.geometry.attributes.uv1);
  const jersey = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.85, sheen: 0.45, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide, vertexColors: true });
  jersey.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 numuv; varying vec2 vNum; varying float vNz;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvNz = objectNormal.z;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNum = numuv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vNum; varying float vNz; uniform vec3 uMain, uSleeve, uTrim, uNum; uniform sampler2D uTex;')
      .replace('#include <color_fragment>', `
        vec3 m = vColor.rgb; float ms = m.r + m.g + m.b;
        diffuseColor.rgb = ms < 0.05 ? uMain : (uMain * m.r + uSleeve * m.g + uTrim * m.b) / ms;
        if (vNum.x > 0.0 && vNum.x < 1.0 && vNum.y > 0.0 && vNum.y < 1.0 && (vNum.x < 0.5 ? vNz > 0.15 : vNz < -0.15)) {
          float na = texture2D(uTex, vNum).r;
          diffuseColor.rgb = mix(diffuseColor.rgb, uNum, na);
        }`);
  };
  owned.push(jersey); jersey.userData.uni = uni;
  const std = (c: string, o: THREE.MeshPhysicalMaterialParameters = {}) => { const m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.7, sheen: 0.8, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide, ...o }); owned.push(m); return m; };
  const shorts = std('#222'), socks = std('#fff');
  const upgrade = (src: THREE.MeshStandardMaterial, o: THREE.MeshPhysicalMaterialParameters = {}) => {
    const m = new THREE.MeshPhysicalMaterial({ map: src.map, color: src.color, roughness: src.roughness, metalness: 0, side: THREE.DoubleSide, ...o }); owned.push(m); return m;
  };
  let hairMat = null as THREE.MeshPhysicalMaterial | null;
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh; if (!mesh.isMesh || mesh.name === 'eyeball') return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    switch (mesh.name) {
      case 'jersey': mesh.material = jersey; break;
      case 'shorts': mesh.material = shorts; break;
      case 'socks': mesh.material = socks; break;
      case 'body': mesh.material = upgrade(src, { roughness: 0.5, sheen: 0.6, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffc9b0') }); break;
      case 'hair': hairMat = upgrade(src, { alphaTest: 0.45, transparent: false, depthWrite: true, roughness: 0.5, sheen: 0.3, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffd9b0'), clearcoat: 0 }); mesh.material = hairMat; break;
      case 'brows': case 'lashes': mesh.material = upgrade(src, { alphaTest: 0.4, transparent: false, depthWrite: true }); break;
      case 'eye_l': case 'eye_r': mesh.material = upgrade(src, { roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.3 }); break;
      case 'shoes': mesh.material = upgrade(src, { roughness: 0.5, sheen: 0.3 }); break;
      default: mesh.material = upgrade(src);
    }
    mesh.castShadow = !['eye_l', 'eye_r', 'brows', 'lashes', 'teeth', 'tongue'].includes(mesh.name);
    mesh.receiveShadow = true; mesh.frustumCulled = false;
  });
  // ponytail: weight each hair vertex by how far it hangs below/behind the head, then offset by a lagged spring (uSway)
  const sway = { value: new THREE.Vector3() };
  const hm = root.getObjectByName('hair') as THREE.SkinnedMesh | undefined, hd = root.getObjectByName('head');
  if (hm && hd && hairMat) {
    root.updateMatrixWorld(true); hm.skeleton.update();
    const c = hd.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.07, 0.015)), tv = new THREE.Vector3(), n = hm.geometry.attributes.position.count, w = new Float32Array(n);
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (let i = 0; i < n; i++) { hm.getVertexPosition(i, tv); w[i] = ss(0.02, 0.2, c.y + 0.03 - tv.y) * 0.5 + ss(0.04, 0.16, c.z - 0.045 - tv.z) * ss(-0.02, 0.1, c.y + 0.02 - tv.y) * 0.8; }
    hm.geometry.setAttribute('sway', new THREE.BufferAttribute(w, 1));
    hairMat.onBeforeCompile = (sh) => {
      sh.uniforms.uSway = sway;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float sway; uniform vec3 uSway;').replace('#include <skinning_vertex>', '#include <skinning_vertex>\ntransformed += uSway * sway;');
    };
  }
  const clampN = (x: number) => Math.min(2.2, x);
  const col = (c: string) => new THREE.Color(c);
  const sheenOf = (c: THREE.Color) => { const h = { h: 0, s: 0, l: 0 }; c.getHSL(h); return new THREE.Color().setHSL(h.h, h.s * 0.6, Math.min(0.85, h.l + 0.4)); };
  return {
    sway,
    setKit(kit) {
      uni.uMain.value.set(kit.jersey); uni.uSleeve.value.set(kit.sleeve);
      const clean = (c: string) => (c.startsWith('rgba') ? '#ffffff' : c);
      uni.uTrim.value.set(clean(kit.trim ?? kit.number)); uni.uNum.value.set(clean(kit.number));
      jersey.sheenColor.copy(sheenOf(uni.uMain.value));
      shorts.color.set(kit.shorts); shorts.sheenColor.copy(sheenOf(col(kit.shorts))).multiplyScalar(0.5);
      socks.color.set(kit.socks ?? kit.sleeve); socks.sheenColor.copy(sheenOf(socks.color));
    },
    dispose() { owned.forEach((o) => o.dispose()); },
  };
}
