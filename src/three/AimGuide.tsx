import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useQuality } from './quality';

export interface AimInfo { onTarget: boolean; corner: boolean }
export interface AimGuideApi {
  /** path: points from the ball to the goal plane (e.g. guidePath().path); target: where it crosses z = 0; strength 0..1 = share of the arc shown (the reticle is always shown, fainter at 0). */
  show(path: THREE.Vector3[], target: THREE.Vector3, info: AimInfo, strength: number): void;
  hide(): void;
}

const COL_ON = new THREE.Color('#d6f1ff'), COL_CORNER = new THREE.Color('#ffc83d'), COL_MISS = new THREE.Color('#ff5a5f');
const DOTS = { low: 22, medium: 34, high: 44 };
const DOT_R = 0.06, DOT_R_END = 0.04; // world radius at the ball end / goal end (perspective shrinks them further)
const SKIP = 0.07; // arc share left clear next to the ball
const FLOW = 0.35; // dots drift this many spacings per second

const dotMat = () => new THREE.ShaderMaterial({
  transparent: true, depthTest: false, depthWrite: false,
  uniforms: { uColor: { value: new THREE.Color() } },
  vertexShader: `attribute float aAlpha; varying vec2 vUv; varying float vA;
    void main(){ vUv = uv; vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform vec3 uColor; varying vec2 vUv; varying float vA;
    void main(){ float d = length(vUv - 0.5) * 2.0;
      float core = 1.0 - smoothstep(0.5, 0.6, d), halo = 1.0 - smoothstep(0.88, 1.0, d);
      vec3 c = mix(vec3(0.02, 0.07, 0.16), uColor, core);
      gl_FragColor = vec4(c, halo * vA * mix(0.8, 1.0, core)); }`,
});

const ringMat = () => new THREE.ShaderMaterial({
  transparent: true, depthTest: false, depthWrite: false,
  uniforms: { uColor: { value: new THREE.Color() }, uTime: { value: 0 }, uMode: { value: 0 }, uAlpha: { value: 1 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform vec3 uColor; uniform float uTime, uMode, uAlpha; varying vec2 vUv;
    float band(float d, float r, float w){ return 1.0 - smoothstep(0.0, w, abs(d - r)); }
    void main(){
      vec2 p = (vUv - 0.5) * 2.0; float d = length(p);
      float pulse = 1.0 + 0.05 * sin(uTime * 5.0);
      float ring = band(d, 0.52 * pulse, 0.05);
      float halo = band(d, 0.52 * pulse, 0.16) * 0.35;
      float rip = fract(uTime * 0.8); // an expanding echo
      float echo = band(d, 0.5 + rip * 0.45, 0.04) * (1.0 - rip) * 0.6;
      float tick = 0.0;
      vec2 q = abs(p);
      tick += (1.0 - smoothstep(0.0, 0.035, min(q.x, q.y))) * smoothstep(0.62, 0.7, max(q.x, q.y)) * (1.0 - smoothstep(0.84, 0.92, max(q.x, q.y)));
      float dot_ = 1.0 - smoothstep(0.05, 0.075, d);
      float cross = 0.0;
      if (uMode > 1.5) { // miss: an X
        vec2 r = vec2(p.x + p.y, p.x - p.y) * 0.7071;
        cross = (1.0 - smoothstep(0.02, 0.045, min(abs(r.x), abs(r.y)))) * (1.0 - smoothstep(0.3, 0.34, d));
        dot_ = 0.0; echo = 0.0;
      }
      float star = 0.0;
      if (uMode > 0.5 && uMode < 1.5) { // corner: sparkle
        float a = atan(p.y, p.x); star = (1.0 - smoothstep(0.0, 0.1, d - 0.1 - 0.18 * pow(abs(cos(a * 2.0 + uTime * 2.0)), 6.0))) * 0.9;
      }
      float a = clamp(ring + halo + echo + tick + dot_ + cross + star, 0.0, 1.0);
      float shadow = band(d, 0.52 * pulse, 0.12) * 0.7;
      vec3 c = mix(vec3(0.02, 0.07, 0.16), uColor, clamp(ring + tick + dot_ + cross + star + echo + halo, 0.0, 1.0));
      gl_FragColor = vec4(c, max(a, shadow) * uAlpha); }`,
});

/** Dotted aim arc + target reticle. Drive it from the drag loop: show() on every frame, hide() on release. */
export const AimGuide = forwardRef<AimGuideApi>(function AimGuide(_, ref) {
  const q = useQuality();
  const N = DOTS[q];
  const { camera } = useThree();
  const dots = useRef<THREE.InstancedMesh>(null!), ring = useRef<THREE.Mesh>(null!);
  const alphaAttr = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(N), 1), [N]);
  const dMat = useMemo(dotMat, []), rMat = useMemo(ringMat, []);
  const st = useMemo(() => ({
    pts: [] as THREE.Vector3[], cum: [0] as number[], len: 0, strength: 1, visible: false, fade: 0, t: 0,
    target: new THREE.Vector3(), color: new THREE.Color().copy(COL_ON), want: COL_ON, tScale: 0,
  }), []);
  const m = useMemo(() => new THREE.Matrix4(), []), p = useMemo(() => new THREE.Vector3(), []), s = useMemo(() => new THREE.Vector3(), []), qt = useMemo(() => new THREE.Quaternion(), []);

  useImperativeHandle(ref, () => ({
    show(path, target, info, strength) {
      st.pts.length = 0; st.cum.length = 0; st.len = 0;
      for (let i = 0; i < path.length; i++) {
        st.pts.push(path[i]);
        if (i) st.len += path[i].distanceTo(path[i - 1]);
        st.cum.push(st.len);
      }
      st.target.copy(target); st.strength = THREE.MathUtils.clamp(strength, 0, 1);
      st.want = info.corner ? COL_CORNER : info.onTarget ? COL_ON : COL_MISS;
      rMat.uniforms.uMode.value = info.corner ? 1 : info.onTarget ? 0 : 2;
      if (!st.visible) st.color.copy(st.want);
      st.visible = true;
    },
    hide() { st.visible = false; },
  }), [st, rMat]);

  useFrame((_, dt) => {
    st.t += dt;
    st.fade += ((st.visible ? 1 : 0) - st.fade) * Math.min(1, dt * (st.visible ? 14 : 22));
    const on = st.fade > 0.01 && st.pts.length > 1;
    dots.current.visible = ring.current.visible = on;
    if (!on) return;
    st.color.lerp(st.want, Math.min(1, dt * 12));
    dMat.uniforms.uColor.value.copy(st.color); rMat.uniforms.uColor.value.copy(st.color);
    rMat.uniforms.uTime.value = st.t;
    // reticle: faint with no arc, full otherwise; pops in
    const reach = st.strength;
    rMat.uniforms.uAlpha.value = st.fade * (0.65 + 0.35 * Math.min(1, reach * 2));
    st.tScale += ((st.visible ? 1 : 0.6) - st.tScale) * Math.min(1, dt * 12);
    ring.current.position.copy(st.target);
    ring.current.scale.setScalar(1.0 * (0.7 + 0.3 * st.tScale));
    // dots: evenly spaced by arc length over the shown share, drifting towards the goal
    const shown = st.len * (SKIP + (1 - SKIP) * st.strength) * (st.strength > 0 ? 1 : 0);
    const gap = (st.len * 0.93) / N, flow = (st.t * FLOW) % 1;
    const al = alphaAttr.array as Float32Array;
    qt.copy(camera.quaternion);
    let j = 0, seg = 1;
    for (let i = 0; i < N; i++) {
      const dist = st.len * SKIP + ((i + flow) % N) * gap; // flows by wrapping, the wrap point is invisible (alpha 0 at both ends)
      const u = dist / st.len; // 0 ball .. 1 goal
      let a = 0;
      if (dist <= shown && st.strength > 0) {
        while (seg < st.cum.length - 1 && st.cum[seg] < dist) seg++;
        while (seg > 1 && st.cum[seg - 1] > dist) seg--;
        const f = (dist - st.cum[seg - 1]) / Math.max(1e-6, st.cum[seg] - st.cum[seg - 1]);
        p.lerpVectors(st.pts[seg - 1], st.pts[seg], f);
        const edge = Math.min(1, (u - SKIP) / 0.06) * Math.min(1, (shown / st.len - u) / 0.1);
        a = Math.max(0, edge) * (1 - 0.3 * u) * st.fade;
        const r = DOT_R + (DOT_R_END - DOT_R) * u;
        s.setScalar(r * 2);
        m.compose(p, qt, s);
        dots.current.setMatrixAt(j, m);
        al[j++] = a;
      }
    }
    for (let k = j; k < N; k++) { s.setScalar(0); m.compose(p, qt, s); dots.current.setMatrixAt(k, m); al[k] = 0; }
    dots.current.instanceMatrix.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  });

  return (
    <group renderOrder={30}>
      <instancedMesh key={N} ref={dots} args={[undefined, undefined, N]} material={dMat} frustumCulled={false} renderOrder={30}>
        <planeGeometry args={[1, 1]}>
          <primitive object={alphaAttr} attach="attributes-aAlpha" />
        </planeGeometry>
      </instancedMesh>
      <mesh ref={ring} material={rMat} renderOrder={31} frustumCulled={false} visible={false}>
        <planeGeometry args={[1, 1]} />
      </mesh>
    </group>
  );
});
export default AimGuide;
