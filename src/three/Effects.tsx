import { useMemo, type ReactElement } from 'react';
import { EffectComposer, Bloom, ToneMapping, N8AO } from '@react-three/postprocessing';
import { ToneMappingMode, Effect } from 'postprocessing';
import { Uniform } from 'three';
import { useQualityConfig } from './quality';
import { TONE } from './Stage';

/** Last-mile look on the tone-mapped image, one pass: light grade (saturation, cool shadows / warm highlights, soft S-curve),
 *  vignette, and a fine animated grain that doubles as dither against banding in the haze. */
class FinishEffect extends Effect {
  constructor() {
    super('Finish', `uniform float sat; uniform float vig; uniform float grain; uniform float time;
      float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, sat);
        c += vec3(-0.008, 0.0, 0.016) * (1.0 - l) + vec3(0.012, 0.005, -0.008) * l;
        c = mix(c, c * c * (3.0 - 2.0 * c), 0.25);
        vec2 d = uv - 0.5; float v = smoothstep(0.85, 0.2, length(d * vec2(1.0, 1.15)));
        c *= mix(1.0 - vig, 1.0, v);
        c += (hash(gl_FragCoord.xy + fract(time) * 91.7) - 0.5) * grain;
        outputColor = vec4(c, inputColor.a);
      }`, { uniforms: new Map<string, Uniform>([['sat', new Uniform(1.08)], ['vig', new Uniform(0.38)], ['grain', new Uniform(0.025)], ['time', new Uniform(0)]]) });
  }
  update(_r: unknown, _i: unknown, dt: number) { const t = this.uniforms.get('time')!; t.value += dt; }
}

/** Post stack, dropped into the <Canvas> next to <Stage/>. Renders nothing on 'low' (plain renderer + native MSAA). */
export default function Effects() {
  const cfg = useQualityConfig();
  const finish = useMemo(() => new FinishEffect(), []);
  if (!cfg.post) return null;
  const fx: (ReactElement | false)[] = [
    cfg.ao && <N8AO key="ao" aoRadius={0.7} distanceFalloff={1.2} intensity={2.2} quality="medium" halfRes />,
    cfg.bloom && <Bloom key="bloom" mipmapBlur intensity={0.75} luminanceThreshold={1.05} luminanceSmoothing={0.25} radius={0.75} />,
    <ToneMapping key="tm" mode={ToneMappingMode[TONE.pp]} />,
    <primitive key="fin" object={finish} />,
  ];
  return <EffectComposer multisampling={cfg.msaa} enableNormalPass={false}>{fx.filter(Boolean) as JSX.Element[]}</EffectComposer>;
}
