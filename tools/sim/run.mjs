// `npm run sim`: loads the real game modules through vite (TS, ?url, import.meta.glob) and runs tools/sim/main.ts in Node.
import { createServer } from 'vite';

const root = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const swap = {
  // GLBs come from disk with textures stripped (Node cannot decode them); sound is silent
  '/src/three/character/load.ts': "export { loadCharacter } from '/tools/sim/load.ts';",
  '/src/sound.ts': 'const mute = new Proxy({}, { get: () => () => {} }); export const sfx = mute, arenaSfx = mute;',
};
const server = await createServer({
  root, configFile: false, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [{ name: 'sim-swap', enforce: 'pre', load: (id) => { const k = Object.keys(swap).find((s) => id === root + s); return k ? swap[k] : null; } }],
});
let code = 1;
try { code = await (await server.ssrLoadModule('/tools/sim/main.ts')).main(process.argv.slice(2), root); }
catch (e) { server.ssrFixStacktrace(e); console.error(e); }
await server.close();
process.exit(code);
