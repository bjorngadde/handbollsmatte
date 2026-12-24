import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { moment } from './fx';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { standsGeometry, speckleTexture } from './layout';
import { scoreboardTexture } from './led';

/** Terraces: dark concrete with a crowd-coloured speckle (this is what the floor reflection "sees" of the stands). */
export function Stands() {
  const geo = useMemo(standsGeometry, []);
  const map = useMemo(speckleTexture, []);
  return <mesh geometry={geo}><meshStandardMaterial map={map} color="#6b7a96" roughness={0.9} metalness={0} /></mesh>;
}

export const RIG_X = [-7.5, 0, 7.5], RIG_Z = [2, 10, 18, 26, 34, 42];
export const RIG_Y = 12.6;

/** Roof deck + trusses (dark), light rig frames and the emissive panels that bloom. */
export function Roof() {
  const { deck, panels } = useMemo(() => {
    const beams: THREE.BufferGeometry[] = [], frames: THREE.BufferGeometry[] = [], pans: THREE.BufferGeometry[] = [];
    for (let z = -16; z <= 52; z += 4.5) beams.push(new THREE.BoxGeometry(70, 0.5, 0.35).translate(0, 14.3, z));
    for (let x = -32; x <= 32; x += 8) beams.push(new THREE.BoxGeometry(0.35, 0.6, 76).translate(x, 14.0, 18));
    for (const x of RIG_X) for (const z of RIG_Z) {
      frames.push(new THREE.BoxGeometry(6.6, 0.25, 1.9).translate(x, RIG_Y + 0.12, z));
      pans.push(new THREE.PlaneGeometry(6.2, 1.5).rotateX(Math.PI / 2).translate(x, RIG_Y - 0.02, z));
    }
    return { deck: mergeGeometries([...beams, ...frames], false)!, panels: mergeGeometries(pans, false)! };
  }, []);
  const pm = useRef<THREE.MeshBasicMaterial>(null!);
  useFrame(() => { const k = moment.strobe * 40; pm.current.color.setRGB(7 + k, 7.4 + k, 8 + k); }); // goal strobe
  return (
    <>
      <mesh geometry={deck}><meshStandardMaterial color="#0c1424" roughness={0.8} metalness={0.5} /></mesh>
      <mesh rotation-x={Math.PI / 2} position={[0, 15, 18]}><planeGeometry args={[90, 90]} /><meshBasicMaterial color="#04070e" fog={false} /></mesh>
      <mesh geometry={panels}><meshBasicMaterial ref={pm} color={[7, 7.4, 8] as unknown as THREE.ColorRepresentation} fog={false} /></mesh>
    </>
  );
}

/** Faint volumetric shafts under the rigs: additive, fresnel-soft, vertical fade. */
export function Shafts() {
  const geo = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    for (const x of RIG_X) for (const z of RIG_Z) {
      const g = new THREE.CylinderGeometry(1.5, 4.4, RIG_Y - 0.2, 20, 1, true).translate(x, (RIG_Y - 0.2) / 2 + 0.2, z);
      const n = g.attributes.position.count, t = new Float32Array(n);
      for (let i = 0; i < n; i++) t[i] = (g.attributes.position.getY(i) - 0.2) / (RIG_Y - 0.2);
      g.setAttribute('aT', new THREE.BufferAttribute(t, 1));
      parts.push(g);
    }
    return mergeGeometries(parts, false)!;
  }, []);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `attribute float aT; varying float vT; varying vec3 vN; varying vec3 vV;
      void main(){ vT = aT; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vT; varying vec3 vN; varying vec3 vV;
      void main(){ float f = abs(dot(normalize(vN), normalize(vV))); float a = pow(f, 2.0) * pow(max(vT, 0.0), 1.6) * 0.075; // pow of a negative base is NaN (MSAA can push varyings past 0)
        gl_FragColor = vec4(vec3(0.62, 0.74, 1.0) * a, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }), []);
  return <mesh geometry={geo} material={mat} renderOrder={5} layers={1} />;
}

/** Hanging four-sided scoreboard over the centre line. */
export function Scoreboard() {
  const map = useMemo(scoreboardTexture, []);
  return (
    <group position={[0, 9.3, 20]}>
      <mesh>
        <boxGeometry args={[3.6, 2.1, 3.6]} />
        {[0, 1, 2, 3].map((i) => <meshBasicMaterial key={i} attach={`material-${i < 2 ? i : i + 2}`} map={map} color={[1.5, 1.5, 1.5] as unknown as THREE.ColorRepresentation} />)}
        <meshStandardMaterial attach="material-2" color="#10192b" /><meshStandardMaterial attach="material-3" color="#10192b" />
      </mesh>
      <mesh position={[0, 1.2, 0]}><boxGeometry args={[3.8, 0.3, 3.8]} /><meshStandardMaterial color="#10192b" roughness={0.5} metalness={0.6} /></mesh>
      {[[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]].map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 3.2, z]}><cylinderGeometry args={[0.02, 0.02, 4.4, 4]} /><meshBasicMaterial color="#05080f" /></mesh>
      ))}
    </group>
  );
}

/** The goal at the far end (z = 40): frame + net, simple. */
export function FarGoal() {
  const red = <meshStandardMaterial color="#e63946" roughness={0.4} />;
  return (
    <group position={[0, 0, 40]} rotation-y={Math.PI}>
      {[-1.54, 1.54].map((x) => <mesh key={x} position={[x, 1, 0]}>{<boxGeometry args={[0.08, 2, 0.08]} />}{red}</mesh>)}
      <mesh position={[0, 2.04, 0]}><boxGeometry args={[3.16, 0.08, 0.08]} />{red}</mesh>
      <mesh position={[0, 1, -0.5]}><planeGeometry args={[3.1, 2]} /><meshStandardMaterial color="#dfe6f2" transparent opacity={0.22} side={THREE.DoubleSide} /></mesh>
    </group>
  );
}
