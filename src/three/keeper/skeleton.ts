import * as THREE from 'three';

/** Body proportions (m). Keeper is ~1.9 m with a slightly big head and hands. */
export const D0 = {
  pelvisY: 1.0, hipX: 0.1, hipY: -0.02, thigh: 0.45, shin: 0.44, ankle: 0.09,
  spine: 0.1, chest: 0.17, neck: 0.27, head: 0.1,
  shX: 0.21, shY: 0.21, upper: 0.33, fore: 0.3, hand: 0.13,
};

/** Live proportions: cartoon by default; the Anna profile overwrites them (setProfile) before a skeleton is built. */
export const D = { ...D0 };
export function setProfile(p: Partial<typeof D0> | null) { Object.assign(D, D0, p ?? {}); }

/** The joint hierarchy. Visuals are parented to these; all animation is expressed as joint transforms, so a skinned glTF could replace the meshes. */
export interface Skeleton {
  root: THREE.Group;
  pelvis: THREE.Group; spine: THREE.Group; chest: THREE.Group; neck: THREE.Group; head: THREE.Group;
  sh: THREE.Group[]; el: THREE.Group[]; wr: THREE.Group[];
  hip: THREE.Group[]; kn: THREE.Group[]; an: THREE.Group[];
}
const g = (name: string, parent: THREE.Object3D, x = 0, y = 0, z = 0) => { const o = new THREE.Group(); o.name = name; o.position.set(x, y, z); parent.add(o); return o; };

export function buildSkeleton(): Skeleton {
  const root = new THREE.Group(); root.name = 'keeperRoot';
  const pelvis = g('pelvis', root, 0, D.pelvisY, 0);
  const spine = g('spine', pelvis, 0, D.spine);
  const chest = g('chest', spine, 0, D.chest);
  const neck = g('neck', chest, 0, D.neck);
  const head = g('head', neck, 0, D.head);
  const sh: THREE.Group[] = [], el: THREE.Group[] = [], wr: THREE.Group[] = [], hip: THREE.Group[] = [], kn: THREE.Group[] = [], an: THREE.Group[] = [];
  [-1, 1].forEach((s) => {
    const a = g('shoulder', chest, s * D.shX, D.shY); sh.push(a);
    const b = g('elbow', a, 0, -D.upper); el.push(b);
    wr.push(g('wrist', b, 0, -D.fore));
    const h = g('hip', pelvis, s * D.hipX, D.hipY); hip.push(h);
    const k = g('knee', h, 0, -D.thigh); kn.push(k);
    an.push(g('ankle', k, 0, -D.shin));
  });
  return { root, pelvis, spine, chest, neck, head, sh, el, wr, hip, kn, an };
}
