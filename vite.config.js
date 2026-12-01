import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'node:path';
import { savePlugin } from './tools/vite-save-plugin.js';

const r = (p) => resolve(import.meta.dirname, p);

// Tool pages are added here as they are created (texture-lab, model-lab, world-editor).
const toolPages = {
  'texture-lab': r('apps/texture-lab/index.html'),
  'model-lab': r('apps/model-lab/index.html'),
  'world-editor': r('apps/world-editor/index.html'),
};

export default defineConfig(({ mode }) => ({
  // content/ is served as-is: /assets/... = exported assets, /recipes/... = recipes.
  publicDir: 'content',
  plugins: [basicSsl(), savePlugin({ root: r('content') })],
  resolve: {
    alias: {
      '@engine': r('engine'),
      '@gen': r('gen'),
      '@ui': r('ui'),
      '@content': r('content'),
    },
  },
  server: {
    // Tools write into content/ while running; don't reload pages when they do.
    watch: { ignored: ['**/content/**'] },
  },
  build: {
    assetsDir: '_app', // avoid mixing bundled JS with content/assets
    rollupOptions: {
      input:
        mode === 'all'
          ? { launcher: r('index.html'), game: r('apps/game/index.html'), ...toolPages }
          : { game: r('apps/game/index.html') },
    },
  },
  test: {
    include: ['tests/**/*.test.js'],
  },
}));
