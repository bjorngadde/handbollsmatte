import { arenaSfx, sfx } from '../../sound';
import type { ArenaApi, Mood, ShooterApi, ShotResult } from '../types';
import type { KeeperHandle } from '../keeper/Keeper';
import type { ConfettiApi } from '../Confetti';
import { HOLD } from './script';
import type { GameState } from './state';

export interface ResultCast {
  keeper: KeeperHandle | null;
  shooter: ShooterApi | null;
  arena: ArenaApi | null;
  confetti: ConfettiApi | null;
  setMood(m: Exclude<Mood, 'idle'>, secs: number): void;
}

/** Stage a decided shot: sound, crowd, keeper reaction, slow motion and the camera cut. */
export function presentResult(g: GameState, r: ShotResult, c: ResultCast) {
  g.pending = r; g.held = 0; g.hold = HOLD[r];
  c.keeper?.outcome(r);
  c.shooter?.outcome(r);
  c.arena?.react(r);
  const d = g.director, side = g.sim.pos.x >= 0 ? 1 : -1;
  if (r === 'goal' || r === 'corner') {
    sfx.goal(); arenaSfx.roar(r === 'corner' ? 1.3 : 1); c.setMood('sad', 2.2);
    // slow motion as the ball hits the net, then cut behind the goal to watch the net settle
    g.slowUntil = g.time + (r === 'corner' ? 0.85 : 0.6);
    g.cutAt = g.slowUntil; g.cutTo = () => d.set(r === 'corner' ? 'orbit' : 'netcam', true, side); // krysset gets the sweeping orbit
    c.confetti?.burst(g.tmp.a.set(g.sim.pos.x, Math.min(1.8, g.sim.pos.y), -0.4), r === 'corner' ? 1.3 : 1);
    d.bump(0.35);
  } else if (r === 'save') {
    sfx.save(); setTimeout(sfx.cheer, 250); arenaSfx.roar(0.5); c.setMood('cheer', 2.2);
    g.slowUntil = g.time + 0.3;
    g.cutAt = g.time + 0.45; g.cutTo = () => d.set('keeper', true, side);
  } else { if (r !== 'post') sfx.miss(); arenaSfx.ooh(); } // the post already rang on impact
}
