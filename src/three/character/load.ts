import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const cache = new Map<string, Promise<GLTF>>();
/** Loads (once per url) a meshopt-compressed character GLB. The single-file build inlines the url as a data URI. */
export function loadCharacter(url: string): Promise<GLTF> {
  let p = cache.get(url);
  if (!p) {
    const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder);
    p = l.loadAsync(url); cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}
