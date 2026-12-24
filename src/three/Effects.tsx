import { useMemo, type ReactElement } from 'react';
import { EffectComposer, Bloom, ToneMapping, DepthOfField } from '@react-three/postprocessing';
import { ToneMappingMode, Effect, ShaderPass } from 'postprocessing';
import { ShaderMaterial, Uniform } from 'three';
import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';
import { getFocus, grade, moment, tickGrade, useFocusOn } from './arena/fx';
import { useQualityConfig } from './quality';
import { TONE } from './Stage';

/** Last-mile look on the tone-mapped image, one pass: light grade (saturation, cool shadows / warm highlights, soft S-curve),
 *  vignette, and a fine animated grain that doubles as dither against banding in the haze. */
class FinishEffect extends Effect {
  constructor() {
    super('Finish', `uniform float sat; uniform float vig; uniform float grain; uniform float time; uniform float warm; uniform float contrast; uniform float dim; uniform float flash;
      float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, sat);
        c += vec3(-0.008, 0.0, 0.016) * (1.0 - l) + vec3(0.012, 0.005, -0.008) * l;
        c = mix(c, c * c * (3.0 - 2.0 * c), 0.25);
        c = clamp((c - 0.4) * (1.0 + contrast) + 0.4, 0.0, 1.0) * vec3(1.0 + warm * 0.09, 1.0 + warm * 0.015, 1.0 - warm * 0.11);
        vec2 d = uv - 0.5; float v = smoothstep(0.85, 0.2, length(d * vec2(1.0, 1.15)));
        c *= mix(1.0 - vig, 1.0, v);
        c *= 1.0 - dim * 0.3 * (1.0 - smoothstep(0.7, 0.15, length(d * vec2(1.0, 1.1)))); // drag: pull the eye to the centre / goal
        c += flash * 0.1;
        c += (hash(gl_FragCoord.xy + fract(time) * 91.7) - 0.5) * grain;
        outputColor = vec4(c, inputColor.a);
      }`, { uniforms: new Map<string, Uniform>([['sat', new Uniform(1.08)], ['vig', new Uniform(0.38)], ['grain', new Uniform(0.025)], ['time', new Uniform(0)], ['warm', new Uniform(0)], ['contrast', new Uniform(0)], ['dim', new Uniform(0)], ['flash', new Uniform(0)]]) });
  }
  update(_r: unknown, _i: unknown, dt: number) {
    this.uniforms.get('time')!.value += dt; tickGrade(dt);
    this.uniforms.get('warm')!.value = grade.warm; this.uniforms.get('contrast')!.value = grade.contrast;
    this.uniforms.get('dim')!.value = moment.dim; this.uniforms.get('flash')!.value = moment.strobe;
  }
}

/** First pass of the post stack: replaces NaN/Inf pixels with black and clamps the rest. One bad pixel from any scene
 *  shader would otherwise be spread over the whole frame by the mipmap bloom (seen as an all-black court on real GPUs).
 *  Tests the exponent bits because drivers may optimise isnan() away. Its own pass, so bloom reads the cleaned image. */
function sanitizePass() {
  return new ShaderPass(new ShaderMaterial({
    name: 'Sanitize',
    uniforms: { inputBuffer: new Uniform(null) },
    vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: `uniform sampler2D inputBuffer; varying vec2 vUv;
      void main() {
        vec4 c = texture2D(inputBuffer, vUv);
        bvec4 bad = equal(floatBitsToUint(c) & uvec4(0x7f800000u), uvec4(0x7f800000u));
        gl_FragColor = any(bad) ? vec4(0.0, 0.0, 0.0, 1.0) : clamp(c, 0.0, 1000.0);
      }`,
    depthTest: false, depthWrite: false,
  }), 'inputBuffer');
}

/** Post stack, dropped into the <Canvas> next to <Stage/>. Renders nothing on 'low' (plain renderer + native MSAA). */
export default function Effects() {
  const cfg = useQualityConfig();
  const dofOn = useFocusOn() && cfg.dof;
  const dof = useRef<any>(null);
  // ease focus distance / blur so a cut-away rack-focus glides instead of popping
  useFrame((_, dt) => {
    const e = dof.current; if (!e) return;
    const f = getFocus(), k = Math.min(1, dt * 5);
    const m = e.cocMaterial; m.worldFocusDistance += (f.dist - m.worldFocusDistance) * k; m.worldFocusRange += (f.range - m.worldFocusRange) * k;
    e.bokehScale += (f.blur - e.bokehScale) * k;
  });
  const finish = useMemo(() => new FinishEffect(), []);
  const sanitize = useMemo(sanitizePass, []);
  if (!cfg.post) return null;
  const fx: (ReactElement | false)[] = [
    <primitive key="sanitize" object={sanitize} />,
    dofOn && <DepthOfField key="dof" ref={dof} worldFocusDistance={getFocus().dist} worldFocusRange={getFocus().range} bokehScale={getFocus().blur} resolutionScale={0.5} />,
    cfg.bloom && <Bloom key="bloom" mipmapBlur intensity={0.75} luminanceThreshold={1.05} luminanceSmoothing={0.25} radius={0.75} />,
    <ToneMapping key="tm" mode={ToneMappingMode[TONE.pp]} />,
    <primitive key="fin" object={finish} />,
  ];
  return <EffectComposer multisampling={cfg.msaa} enableNormalPass={false}>{fx.filter(Boolean) as JSX.Element[]}</EffectComposer>;
}
