// Standalone engine server: serves the built engine (dist/, from `npm run build`) + the backend (server/api.js).
//   npm start            -> http://localhost:5173
//   npm start -- 8080    -> another port
// Plain HTTP: WebGPU needs a secure context, which localhost is. (For the phone use `npm run dev`: HTTPS.)

import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, sendFile } from './api.js';

const engineRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dist = join(engineRoot, 'dist');
const port = Number(process.argv[2] ?? process.env.PORT ?? 5173);

if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ is missing: run `npm run build` first.');
  process.exit(1);
}

const api = createApi({ engineRoot });

createServer((req, res) => {
  api(req, res, () => {
    // static files of the built engine; a folder URL serves its index.html
    let path = decodeURIComponent(new URL(req.url ?? '', 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(dist, '.' + path);
    sendFile(req, res, file.startsWith(dist + sep) ? file : null);
  });
}).listen(port, 'localhost', () => console.log(`Engine running at http://localhost:${port}/`));
