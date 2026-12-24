// Dev-only sandbox: http://localhost:5199/lab.html?scene=keeper|goal|arena|game
// Not part of the production build (vite only builds index.html).
import { createRoot } from 'react-dom/client';
import KeeperLab from './KeeperLab';
import GoalLab from './GoalLab';
import ArenaLab from './ArenaLab';
import GameLab from './GameLab';

const scenes: Record<string, () => JSX.Element> = { keeper: KeeperLab, goal: GoalLab, arena: ArenaLab, game: GameLab };
const name = new URLSearchParams(location.search).get('scene') ?? 'arena';
const Scene = scenes[name] ?? ArenaLab;
createRoot(document.getElementById('root')!).render(<Scene />);
