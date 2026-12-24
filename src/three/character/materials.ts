import * as THREE from 'three';
import type { Kit } from '../../keepers';
import { buildKitMaterials } from './kit';

export interface CharacterMats {
  /** ponytail offset uniform (fed by HairSway) */
  sway: { value: THREE.Vector3 };
  setKit(kit: Kit): void;
  dispose(): void;
}

/** Re-material an MPFB character: kit from vertex masks, PBR skin / eyes / shoes, alpha-tested hair with a vertex-weighted ponytail sway. */
export function buildCharacterMaterials(root: THREE.Object3D, label = '1'): CharacterMats {
  const kit = buildKitMaterials(root, label);
  const owned: { dispose(): void }[] = [];
  const upgrade = (src: THREE.MeshStandardMaterial, o: THREE.MeshPhysicalMaterialParameters = {}) => {
    const m = new THREE.MeshPhysicalMaterial({ map: src.map, color: src.color, roughness: src.roughness, metalness: 0, side: THREE.DoubleSide, ...o }); owned.push(m); return m;
  };
  let hairMat = null as THREE.MeshPhysicalMaterial | null;
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh; if (!mesh.isMesh || mesh.name === 'eyeball') return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    switch (mesh.name) {
      case 'jersey': mesh.material = kit.jersey; break;
      case 'shorts': mesh.material = kit.shorts; break;
      case 'socks': mesh.material = kit.socks; break;
      case 'body': mesh.material = upgrade(src, { side: THREE.FrontSide, roughness: 0.5, sheen: 0.6, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffc9b0') }); break;
      case 'hair': hairMat = upgrade(src, { alphaTest: 0.45, transparent: false, depthWrite: true, roughness: 0.5, sheen: 0.3, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffd9b0'), clearcoat: 0 }); mesh.material = hairMat; break;
      case 'brows': case 'lashes': mesh.material = upgrade(src, { alphaTest: 0.4, transparent: false, depthWrite: true, roughness: 1, specularIntensity: 0, envMapIntensity: 0, sheen: 0 }); break;
      case 'teeth': mesh.material = upgrade(src, { side: THREE.FrontSide, roughness: 0.65, specularIntensity: 0.3, envMapIntensity: 0.5 }); break;
      case 'tongue': mesh.material = upgrade(src, { side: THREE.FrontSide, roughness: 0.7, specularIntensity: 0.4 }); break;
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
  return { sway, setKit: kit.setKit, dispose() { kit.dispose(); owned.forEach((o) => o.dispose()); } };
}
