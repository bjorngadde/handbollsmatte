import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useQuality } from './quality';

export interface ConfettiApi { burst(at: THREE.Vector3, power?: number): void }

const MAX = 260;
const COLORS = ['#ffd23f', '#ffffff', '#e63946', '#3bd16f', '#4cc9f0', '#f29a3f'];

/** Paper confetti that pops out of the net on a goal and flutters down. CPU-simulated, one instanced draw. */
const Confetti = forwardRef<ConfettiApi>(function Confetti(_, ref) {
  const q = useQuality();
  const count = q === 'low' ? 90 : q === 'medium' ? 170 : MAX;
  const mesh = useRef<THREE.InstancedMesh>(null!);
  const parts = useMemo(() => Array.from({ length: MAX }, () => ({
    p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), life: 0, phase: Math.random() * 6.28,
  })), []);
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), s: new THREE.Vector3(1, 1, 1), c: new THREE.Color() }), []);
  const alive = useRef(0);

  // instances start as identity matrices: hide them all until the first burst
  useLayoutEffect(() => {
    tmp.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX; i++) { mesh.current.setMatrixAt(i, tmp.m); mesh.current.setColorAt(i, tmp.c.set(COLORS[i % COLORS.length])); }
    mesh.current.instanceMatrix.needsUpdate = true;
  }, [tmp]);

  useImperativeHandle(ref, () => ({
    burst(at, power = 1) {
      for (let i = 0; i < count; i++) {
        const k = parts[i];
        const a = Math.random() * Math.PI * 2, up = 2.5 + Math.random() * 4.5 * power;
        k.p.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * 0.6, Math.random() * 0.4, (Math.random() - 0.5) * 0.4));
        k.v.set(Math.cos(a) * (1 + Math.random() * 2.5) * power, up, 1.2 + Math.random() * 3 * power);
        k.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
        k.w.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18);
        k.life = 2.2 + Math.random() * 1.4;
      }
      alive.current = count;
    },
  }), [count, parts, tmp]);

  useFrame((_, delta) => {
    if (!alive.current) return;
    const dt = Math.min(delta, 1 / 20);
    let any = 0;
    for (let i = 0; i < alive.current; i++) {
      const k = parts[i];
      if (k.life <= 0) { tmp.m.makeScale(0, 0, 0); mesh.current.setMatrixAt(i, tmp.m); continue; }
      any++;
      k.life -= dt;
      // paper: strong drag, flutters sideways as it falls
      k.v.y -= 9.81 * dt;
      k.v.multiplyScalar(Math.exp(-2.6 * dt));
      k.v.x += Math.sin(k.life * 7 + k.phase) * 2.2 * dt;
      k.p.addScaledVector(k.v, dt);
      if (k.p.y < 0.005) { k.p.y = 0.005; k.v.set(0, 0, 0); k.w.multiplyScalar(0.8); }
      k.r.x += k.w.x * dt; k.r.y += k.w.y * dt; k.r.z += k.w.z * dt;
      const fade = Math.min(1, k.life * 2);
      tmp.s.setScalar(fade);
      tmp.m.compose(k.p, tmp.q.setFromEuler(k.r), tmp.s);
      mesh.current.setMatrixAt(i, tmp.m);
    }
    mesh.current.instanceMatrix.needsUpdate = true;
    if (!any) alive.current = 0;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, MAX]} frustumCulled={false} castShadow={false}>
      <planeGeometry args={[0.05, 0.032]} />
      <meshStandardMaterial side={THREE.DoubleSide} roughness={0.6} metalness={0.1} emissive="#ffffff" emissiveIntensity={0.12} />
    </instancedMesh>
  );
});

export default Confetti;
