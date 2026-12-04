// The engine's Node backend: one request handler used by the Vite dev server (server/vitePlugin.js) and by
// the standalone server (server/main.js, serves the built engine from dist/).
//
// The engine works on ONE open project at a time (a folder with project.json, see docs/formats.md 0).
//   GET  /assets/...  /recipes/...    files of the open project (never cached)
//   GET  /api/state                   engine state: open project, recent projects, last tool, graphics settings
//   PATCH /api/state                  merge { tool, graphics, tools: { <tool>: {...} }, layouts: { <tool>: {...} } } into the engine state
//   GET  /api/fs?path=                folders inside `path` (folder browser of the Open / New dialogs)
//   POST /api/project/open  { path }  open a project folder
//   POST /api/project/new   { parent, name }  create a project folder from the template, then open it
//   POST /api/save?path=assets/...    write a file of the open project (body = raw bytes)
//   POST /api/build {targets}         start building the open project (<project>/build, server/buildGame.js) in the background
//   GET  /api/build                   the build's progress / result (the Build Game dialog polls it)
//   POST /api/reveal {path}           open a folder of the project in the file manager
// Everything except reading project files is accepted only from this computer: the server is reachable
// from the phone over Wi-Fi, and nobody on the network should read folders or write files here.

import { createReadStream, existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { BUILD_TARGETS, buildGame } from './buildGame.js';
import { spawn } from 'node:child_process';

const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const TYPES = {
  '.json': 'application/json',
  '.bin': 'application/octet-stream',
  '.mesh': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};

export const PROJECT_FILE = 'project.json';
const PROJECT_FORMAT = 'gothic-project';
const MAX_RECENT = 10;

/**
 * @param {{ engineRoot: string }} options  absolute path of the engine repository (holds .engine/ and templates/)
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => void}
 */
export function createApi({ engineRoot }) {
  const stateFile = join(engineRoot, '.engine', 'state.json');
  const template = join(engineRoot, 'templates', 'default');
  /** @type {any} */
  let state = null;
  /** the running / last build: { running, progress 0..1, step, done[], result, error, targets } */
  let job = null;

  async function getState() {
    if (state) return state;
    state = await readFile(stateFile, 'utf8').then(JSON.parse).catch(() => ({}));
    state.version = 1;
    state.recent ??= [];
    state.graphics ??= {};
    state.tools ??= {};
    state.layouts ??= {};
    return state;
  }

  async function writeState() {
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n');
  }

  /** project.json of a folder, or null when it is not a project */
  async function readProject(dir) {
    const info = await readFile(join(dir, PROJECT_FILE), 'utf8').then(JSON.parse).catch(() => null);
    return info?.format === PROJECT_FORMAT ? info : null;
  }

  async function openProject(dir) {
    const info = await readProject(dir);
    if (!info) throw httpError(400, `${dir} is not a project (no ${PROJECT_FILE})`);
    const s = await getState();
    s.project = dir;
    s.recent = [dir, ...s.recent.filter((p) => p !== dir)].slice(0, MAX_RECENT);
    await writeState();
    return info;
  }

  /** absolute path inside the open project, or an error */
  async function projectPath(rel) {
    const s = await getState();
    if (!s.project) throw httpError(409, 'no project is open');
    const root = resolve(s.project);
    const target = resolve(root, rel);
    if (!rel || !target.startsWith(root + sep)) throw httpError(400, 'bad path');
    return target;
  }

  const routes = {
    'GET /api/state': async () => {
      const s = await getState();
      const project = s.project ? await readProject(s.project) : null;
      const recent = await Promise.all(s.recent.map(async (p) => ({ path: p, name: (await readProject(p))?.name ?? null })));
      return { project: project ? { ...project, path: s.project } : null, missing: s.project && !project ? s.project : null, recent, tool: s.tool ?? null, graphics: s.graphics, tools: s.tools, layouts: s.layouts };
    },

    'PATCH /api/state': async (req) => {
      const body = await readJson(req);
      const s = await getState();
      if (typeof body.tool === 'string') s.tool = body.tool;
      if (body.graphics && typeof body.graphics === 'object') s.graphics = body.graphics;
      if (body.tools && typeof body.tools === 'object') for (const [k, v] of Object.entries(body.tools)) s.tools[k] = v;
      if (body.layouts && typeof body.layouts === 'object') for (const [k, v] of Object.entries(body.layouts)) s.layouts[k] = v;
      await writeState();
      return { ok: true };
    },

    'GET /api/fs': async (req) => {
      const url = new URL(req.url ?? '', 'http://x');
      const s = await getState();
      const path = resolve(url.searchParams.get('path') || (s.project ? dirname(s.project) : homedir()));
      const entries = await readdir(path, { withFileTypes: true }).catch(() => {
        throw httpError(404, `cannot read ${path}`);
      });
      const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$')).map((e) => e.name);
      dirs.sort((a, b) => a.localeCompare(b));
      const list = await Promise.all(dirs.map(async (name) => ({ name, path: join(path, name), project: existsSync(join(path, name, PROJECT_FILE)) })));
      const parent = dirname(path);
      return { path, parent: parent !== path ? parent : null, project: await readProject(path), dirs: list, roots: roots() };
    },

    'POST /api/project/open': async (req) => {
      const { path } = await readJson(req);
      if (typeof path !== 'string' || !path) throw httpError(400, 'path missing');
      return openProject(resolve(path));
    },

    'POST /api/project/new': async (req) => {
      const { parent, name } = await readJson(req);
      if (typeof parent !== 'string' || typeof name !== 'string' || !name.trim()) throw httpError(400, 'parent folder and name needed');
      const folder = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      const dir = resolve(parent, folder);
      if (existsSync(dir) && (await readdir(dir)).length) throw httpError(409, `${dir} already exists and is not empty`);
      await mkdir(dir, { recursive: true });
      await cp(template, dir, { recursive: true });
      const info = { format: PROJECT_FORMAT, version: 1, name: name.trim() };
      await writeFile(join(dir, PROJECT_FILE), JSON.stringify(info, null, 2) + '\n');
      await mkdir(join(dir, 'assets'), { recursive: true });
      return openProject(dir);
    },

    'POST /api/save': async (req) => {
      const url = new URL(req.url ?? '', 'http://x');
      const target = await projectPath(url.searchParams.get('path') ?? '');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.concat(chunks));
      return { ok: true };
    },

    // Build Game runs in the background; the Build Game dialog polls GET /api/build for its progress
    'POST /api/build': async (req) => {
      const s = await getState();
      const info = s.project ? await readProject(s.project) : null;
      if (!info) throw httpError(409, 'No project is open.');
      if (!existsSync(join(s.project, 'assets', 'world', 'heightmap.json'))) throw httpError(409, 'The project has no built world yet: press Build Geometry in its World Editor first.');
      if (job?.running) throw httpError(409, 'A build is already running.');
      const body = await readJson(req).catch(() => ({}));
      const j = { running: true, progress: 0, step: 'Starting…', done: [], result: null, error: null, targets: body.targets ?? BUILD_TARGETS };
      job = j;
      buildGame({ engineRoot, projectDir: s.project, projectName: info.name ?? 'Game', targets: j.targets, onProgress: (p) => Object.assign(j, p) })
        .then((r) => (j.result = r))
        .catch((err) => (j.error = String(err?.message ?? err)))
        .finally(() => (j.running = false));
      return { started: true };
    },
    'GET /api/build': async () => {
      const s = await getState();
      return { job, output: s.project ? join(s.project, 'build') : null };
    },
    // show a folder of the open project in the system's file manager (the build output)
    'POST /api/reveal': async (req) => {
      const { path } = await readJson(req);
      const s = await getState();
      if (!s.project || !resolve(path).startsWith(resolve(s.project))) throw httpError(400, 'not in the open project');
      await mkdir(path, { recursive: true });
      const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      spawn(cmd, [path], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    },
  };

  return async (req, res, next) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '', 'http://x').pathname);
      // a page folder without its slash (/apps/game): to the page (else the dev server falls back to the engine page)
      if (/^\/apps\/[\w-]+$/.test(path)) {
        res.writeHead(301, { location: `${path}/` });
        return res.end();
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && /^\/(assets|recipes)\//.test(path)) {
        return await sendFile(req, res, await projectPath(path.slice(1)).catch(() => null), true);
      }
      if (!path.startsWith('/api/')) return next();
      const route = routes[`${req.method} ${path}`];
      if (!route) return send(res, 404, { error: 'unknown request' });
      // reading the engine state is fine from the phone (the game reads its graphics settings); the rest is local only
      const readOnly = req.method === 'GET' && path === '/api/state';
      if (!readOnly && !LOCAL.has(req.socket.remoteAddress ?? '')) return send(res, 403, { error: 'local requests only' });
      send(res, 200, await route(req));
    } catch (err) {
      send(res, err.status ?? 500, { error: err.status ? err.message : String(err) });
    }
  };
}

/** Send a file from disk (404 when missing). */
export async function sendFile(req, res, file, noCache = false) {
  const info = file ? await stat(file).catch(() => null) : null;
  if (!file || !info?.isFile()) return send(res, 404, { error: 'not found' });
  res.statusCode = 200;
  res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.setHeader('content-length', info.size);
  if (noCache) res.setHeader('cache-control', 'no-store');
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw httpError(400, 'body is not JSON');
  }
}

/** Drive letters on Windows, / elsewhere; + the home folder. */
function roots() {
  const list = process.platform === 'win32' ? [...'CDEFGHIJ'].map((d) => `${d}:\\`).filter((d) => existsSync(d)) : ['/'];
  return [{ name: `Home (${basename(homedir())})`, path: homedir() }, ...list.map((p) => ({ name: p, path: p }))];
}
