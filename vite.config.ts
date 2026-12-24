import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// The page stays one HTML file, but the 3D models (.glb, ~0.1–1 MB each) ship as separate files next to it,
// so the page itself loads fast and the models are cached by the browser. Runs after vite-plugin-singlefile,
// which otherwise inlines every asset.
const separateModels = (): Plugin => ({
  name: 'separate-models',
  enforce: 'post',
  config(config) {
    config.build ??= {};
    config.build.assetsInlineLimit = (file: string) => !file.endsWith('.glb');
  },
});

export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile(), separateModels()],
  // `npm run dev` talks to the game server (`npm start`) for the global high-score list.
  server: { proxy: { '/api': 'http://localhost:8080' } },
  build: { target: 'es2019' },
});
