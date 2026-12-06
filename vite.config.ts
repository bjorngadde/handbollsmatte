import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
  // `npm run dev` talks to the game server (`npm start`) for the global high-score list.
  server: { proxy: { '/api': 'http://localhost:8080' } },
  build: { target: 'es2019' },
});
