import { useEffect, useState } from 'react';
import Court3D from '../Court3D';
import { KEEPERS } from '../../keepers';
import type { Level } from '../../questions';
import type { ShotResult } from '../types';
import '../../styles.css';
import { CAM_HOME } from '../constants';

// ?cam=x,y,z,lookX,lookY,lookZ overrides the home camera for framing experiments
const cam = new URLSearchParams(location.search).get('cam')?.split(',').map(Number);
if (cam?.length === 6) { CAM_HOME.pos.set(cam[0], cam[1], cam[2]); CAM_HOME.look.set(cam[3], cam[4], cam[5]); }

/** The whole 3D court with fake game props. window.__lab: arm(), taunt(), think(on), kit(i), level(l); window.__court: shoot(x, y, speed, curve), state(). */
export default function GameLab() {
  const [armed, setArmed] = useState(true);
  const [taunt, setTaunt] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [kit, setKit] = useState(0);
  const [level, setLevel] = useState<Level>('medel');
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    (window as unknown as { __lab: unknown }).__lab = {
      arm: () => setArmed(true), taunt: () => setTaunt((n) => n + 1), think: (on: boolean) => { setThinking(on); setArmed(false); },
      kit: (i: number) => setKit(i), level: (l: Level) => setLevel(l), log: () => log,
    };
  });
  const onResult = (r: ShotResult) => { setLog((l) => [...l, r]); setArmed(false); setTimeout(() => setArmed(true), 300); };
  return (
    <div className="game" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div className="courtwrap">
        <Court3D armed={armed} level={level} goals={0} taunt={taunt} thinking={thinking} activity={0} paused={false} kit={KEEPERS[kit].kit} onResult={onResult} />
      </div>
      <div style={{ position: 'absolute', top: 4, left: 4, fontSize: 12, opacity: 0.7 }}>{log.slice(-6).join(' · ')}</div>
    </div>
  );
}
