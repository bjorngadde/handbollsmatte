// Dev-only sandbox: http://localhost:5199/lab.html?scene=keeper|goal|arena|game
// Not part of the production build (vite only builds index.html).
import { createRoot } from 'react-dom/client';
import KeeperLab from './KeeperLab';
import GoalLab from './GoalLab';
import ArenaLab from './ArenaLab';
import GameLab from './GameLab';
import AimLab from './AimLab';
import ShooterLab from './ShooterLab';
import SpringLab from './SpringLab';

const scenes: Record<string, () => JSX.Element> = { keeper: KeeperLab, goal: GoalLab, arena: ArenaLab, game: GameLab, aim: AimLab, shooter: ShooterLab, spring: SpringLab };
const name = new URLSearchParams(location.search).get('scene') ?? 'arena';
const Scene = scenes[name] ?? ArenaLab;
createRoot(document.getElementById('root')!).render(<Scene />);
