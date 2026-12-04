// Dev server: the engine backend (server/api.js) as Vite middleware, so `npm run dev` serves the engine pages
// with hot reload AND the project files / save / state requests.

import { createApi } from './api.js';

/** @param {{ engineRoot: string }} options */
export function enginePlugin({ engineRoot }) {
  return {
    name: 'engine-backend',
    apply: /** @type {const} */ ('serve'),
    configureServer(server) {
      server.middlewares.use(createApi({ engineRoot }));
    },
  };
}
