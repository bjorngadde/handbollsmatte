import { readFile } from 'node:fs/promises';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/** drop images / textures from a GLB's JSON chunk: geometry, skin and animation stay exactly as shipped */
function stripTextures(buf: Buffer): ArrayBuffer {
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'), (k, v) => (/Texture$/.test(k) ? undefined : v));
  delete json.images; delete json.textures; delete json.samplers;
  for (const key of ['extensionsUsed', 'extensionsRequired']) if (json[key]) json[key] = json[key].filter((e: string) => e !== 'EXT_texture_webp');
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const rest = buf.subarray(20 + jsonLen), head = Buffer.from(buf.subarray(0, 20));
  head.writeUInt32LE(20 + text.length + rest.length, 8); head.writeUInt32LE(text.length, 12);
  return new Uint8Array(Buffer.concat([head, text, rest])).buffer;
}

export async function loadCharacter(url: string): Promise<GLTF> {
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  return loader.parseAsync(stripTextures(await readFile(new URL('../..' + url, import.meta.url))), '');
}
