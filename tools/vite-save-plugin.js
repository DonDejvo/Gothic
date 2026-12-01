// Dev-only Vite plugin for content/:
//
// 1. Serves /assets/... and /recipes/... straight from content/ on disk, never cached.
//    (Vite's own public-folder serving only knows the files that existed when the server started,
//    because content/ is excluded from file watching; files the tools write later would 404.)
//
// 2. Lets the browser tools write files into content/:
//      POST /__save?path=assets/world/heightmap.bin   (body = raw file bytes)
//    Only requests from this computer are accepted: the dev server is also reachable from the
//    phone over Wi-Fi (`vite --host`), and nobody on the network should write files on this machine.

import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';

const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const TYPES = {
  '.json': 'application/json',
  '.bin': 'application/octet-stream',
  '.mesh': 'application/octet-stream',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** @param {{ root: string }} options  absolute path of the content/ folder */
export function savePlugin({ root }) {
  return {
    name: 'gothic-content',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const path = decodeURIComponent(new URL(req.url ?? '', 'http://x').pathname);
        if (!/^\/(assets|recipes)\//.test(path)) return next();
        const file = resolve(root, '.' + path);
        if (!file.startsWith(root + sep)) return send(res, 400, 'bad path');
        const info = await stat(file).catch(() => null);
        if (!info?.isFile()) return send(res, 404, 'not found');
        res.statusCode = 200;
        res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
        res.setHeader('content-length', info.size);
        res.setHeader('cache-control', 'no-store');
        if (req.method === 'HEAD') return res.end();
        createReadStream(file).pipe(res);
      });

      server.middlewares.use('/__save', async (req, res) => {
        try {
          if (req.method !== 'POST') return send(res, 405, 'POST only');
          if (!LOCAL.has(req.socket.remoteAddress ?? '')) return send(res, 403, 'local requests only');

          const url = new URL(req.url ?? '', 'http://x');
          const rel = url.searchParams.get('path') ?? '';
          const target = resolve(root, rel);
          if (!rel || !target.startsWith(root + sep)) return send(res, 400, 'bad path');

          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, Buffer.concat(chunks));
          send(res, 200, 'ok');
        } catch (err) {
          send(res, 500, String(err));
        }
      });
    },
  };
}

function send(res, status, text) {
  res.statusCode = status;
  res.setHeader('content-type', 'text/plain');
  res.end(text);
}
