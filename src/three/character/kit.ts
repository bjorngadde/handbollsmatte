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

export interface KitMats { jersey: THREE.Material; shorts: THREE.Material; socks: THREE.Material; setKit(kit: Kit): void; dispose(): void }

/** Team-kit materials: jersey colours from a vertex-colour mask (r body, g sleeves, b trim) + a number via the second UV set; shorts and socks plain tinted. */
export function buildKitMaterials(root: THREE.Object3D, label = '1'): KitMats {
  const tex = numberTexture(label);
  const uni = {
    uMain: { value: new THREE.Color() }, uSleeve: { value: new THREE.Color() }, uTrim: { value: new THREE.Color() }, uNum: { value: new THREE.Color() },
    uTex: { value: tex },
  };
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
  jersey.userData.uni = uni;
  const std = (c: string) => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.7, sheen: 0.8, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide });
  const shorts = std('#222'), socks = std('#fff');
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
    dispose() { tex.dispose(); jersey.dispose(); shorts.dispose(); socks.dispose(); },
  };
}
