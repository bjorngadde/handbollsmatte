import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import annaUrl from '../../assets/keeper/anna.glb?url';

let cache: Promise<GLTF> | null = null;
/** Loads (once) the meshopt-compressed Anna model. The single-file build inlines the url as a data URI. */
export function loadAnna(): Promise<GLTF> {
  if (!cache) {
    const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder);
    cache = l.loadAsync(annaUrl);
    cache.catch(() => { cache = null; });
  }
  return cache;
}
