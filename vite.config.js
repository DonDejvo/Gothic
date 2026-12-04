import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'node:path';
import { enginePlugin } from './server/vitePlugin.js';

const r = (p) => resolve(import.meta.dirname, p);

// The engine: one page (index.html: File menu, tool tabs) + the standalone game page. Project data is not
// part of the engine: the backend (server/api.js) serves the open project's /assets and /recipes.
export default defineConfig({
  publicDir: false,
  plugins: [basicSsl(), enginePlugin({ engineRoot: r('.') })],
  resolve: {
    alias: {
      '@engine': r('engine'),
      '@gen': r('gen'),
      '@ui': r('ui'),
    },
  },
  server: {
    // the tools write project files while running; never reload pages because of that
    watch: { ignored: ['**/projects/**', '**/.engine/**'] },
  },
  build: {
    assetsDir: '_app', // keep bundled files apart from the project's /assets
    rollupOptions: {
      input: { engine: r('index.html'), game: r('apps/game/index.html') },
    },
  },
  test: {
    include: ['tests/**/*.test.js'],
  },
});
