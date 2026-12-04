// Build Game (File > Build Game): the open project as a game, `<project>/build/`:
//
//   web/        the game as a web app: index.html + _app/ (apps/game bundled by Vite: graphics settings, then the
//               game), game.pack (the project's assets in ONE file, engine/io/pack.js; PNG textures that also exist
//               as .ktx2 left out), manifest.webmanifest + icons (installable on phones: host the folder on any HTTPS
//               site, then "Add to Home Screen"; full screen, landscape), local launchers for testing it on this PC
//               (Play (Windows).bat: a tiny PowerShell web server; play.sh: python3), README.txt
//   android/    <name>.apk                 the Android app, the game inside (server/buildAndroid.js)
//   windows/    <Name>/<Name>.exe          desktop apps (Electron, server/buildApps.js)
//   linux/      <name>-linux-x64.tar.gz
//   macos/      <name>-macos-arm64.zip, <name>-macos-x64.zip (unsigned)
//
// A web page needs a web server (browsers don't run module scripts / WebGPU pages from file://); localhost and HTTPS
// count as secure, which WebGPU needs. The desktop apps need none.

import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { PACK_MAGIC, PACK_VERSION, PACK_FILE } from '../engine/io/pack.js';
import { join, resolve } from 'node:path';
import { encodePng } from '../engine/io/png.js';
import { buildApps } from './buildApps.js';
import { buildAndroid } from './buildAndroid.js';

const PORT = 8080;

export const BUILD_TARGETS = ['web', 'android', 'windows', 'linux', 'macos'];

/** rough share of the time each step takes (the Electron downloads: only the first build) */
const WEIGHTS = { page: 4, pack: 6, web: 1, android: 15, windows: 20, linux: 25, 'macos-arm64': 25, 'macos-x64': 25 };

/**
 * Progress over weighted steps: start(id, text) a step, update(0..1) within it, finish(). Reports the whole build's
 * share done (0..1), the current step and the finished steps.
 * @param {string[]} plan  step ids (keys of WEIGHTS) in order
 * @param {(p: { progress: number, step: string, done: string[] }) => void} onProgress
 */
export function makeProgress(plan, onProgress) {
  const weight = (id) => WEIGHTS[id] ?? 1;
  const total = plan.reduce((s, id) => s + weight(id), 0);
  let before = 0;
  let current = null;
  let fraction = 0;
  const done = [];
  const report = () => onProgress({ progress: Math.min(1, (before + (current ? weight(current.id) * fraction : 0)) / total), step: current?.text ?? '', done: [...done] });
  const close = () => {
    if (!current) return;
    before += weight(current.id);
    done.push(current.text.replace(/…$/, ''));
    current = null;
  };
  return {
    start(id, text) {
      close();
      current = { id, text };
      fraction = 0;
      report();
    },
    update(f) {
      fraction = Math.max(0, Math.min(1, f));
      report();
    },
    finish() {
      close();
      before = total;
      report();
    },
  };
}

/**
 * @param {{ engineRoot: string, projectDir: string, projectName: string, targets?: string[],
 *   onProgress?: (p: { progress: number, step: string, done: string[] }) => void }} options
 *   targets: any of BUILD_TARGETS (default all). The other targets' earlier results stay.
 * @returns {Promise<{ dir: string, made: string[], bytes: number }>}
 */
export async function buildGame({ engineRoot, projectDir, projectName, targets = BUILD_TARGETS, onProgress = () => {} }) {
  const want = new Set(targets.filter((t) => BUILD_TARGETS.includes(t)));
  if (!want.size) throw new Error('Pick at least one platform.');
  const desktop = ['windows', 'linux', 'macos'].filter((t) => want.has(t));
  const plan = ['page', 'pack', ...(want.has('web') ? ['web'] : []), ...(want.has('android') ? ['android'] : []), ...desktop.flatMap((t) => (t === 'macos' ? ['macos-arm64', 'macos-x64'] : [t]))];
  const progress = makeProgress(plan, onProgress);
  const root = join(projectDir, 'build');
  // only the chosen platforms' old results go (the others stay)
  for (const t of want) await rm(join(root, t), { recursive: true, force: true });
  // the web build: the web target itself, or (desktop only) a temporary copy the apps are made from
  const out = want.has('web') ? join(root, 'web') : join(root, '.web');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  progress.start('page', 'Bundling the game page…');

  // 1. the game page, bundled (vite is the engine's own dev dependency: available wherever the engine runs)
  const { build } = await import('vite');
  const r = (p) => resolve(engineRoot, p);
  await build({
    configFile: false,
    root: r('apps/game'),
    base: './', // relative paths: the folder works wherever it is served from
    publicDir: false,
    logLevel: 'warn',
    resolve: { alias: { '@engine': r('engine'), '@gen': r('gen'), '@ui': r('ui') } },
    build: {
      outDir: out,
      emptyOutDir: false,
      assetsDir: '_app', // apart from the project's assets/
      rollupOptions: { input: r('apps/game/index.html') },
    },
  });

  // 2. the project's exported assets (not the recipes: the game never reads them) in one file
  progress.start('pack', 'Packing the assets…');
  await writePack(join(projectDir, 'assets'), join(out, PACK_FILE));

  // 3. installable web app (phones: Add to Home Screen): manifest + icons, linked from the page
  if (want.has('web')) progress.start('web', 'Web app for phones and browsers…');
  await writeFile(join(out, 'icon-192.png'), await makeIcon(192));
  await writeFile(join(out, 'icon-512.png'), await makeIcon(512));
  const manifest = {
    name: projectName, short_name: projectName, start_url: './', scope: './', display: 'fullscreen', orientation: 'landscape',
    background_color: '#000000', theme_color: '#000000',
    icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
  };
  await writeFile(join(out, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');
  const html = (await readFile(join(out, 'index.html'), 'utf8'))
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(projectName)}</title>`)
    .replace('</head>', `    <link rel="manifest" href="./manifest.webmanifest" />
    <link rel="apple-touch-icon" href="./icon-192.png" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black" />
    <meta name="theme-color" content="#000000" />
  </head>`);
  await writeFile(join(out, 'index.html'), html);

  // 4. launchers (test the web app on this PC) + readme
  await writeFile(join(out, 'server.ps1'), POWERSHELL_SERVER.replaceAll('$PORT$', String(PORT)));
  await writeFile(join(out, 'Play (Windows).bat'), `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"\r\n`);
  await writeFile(join(out, 'play.sh'), PLAY_SH.replaceAll('$PORT$', String(PORT)), { mode: 0o755 });
  await writeFile(join(out, 'README.txt'), README.replaceAll('$NAME$', projectName).replaceAll('$PORT$', String(PORT)));

  // 5. the Android app (the game inside, offline: server/buildAndroid.js)
  const made = want.has('web') ? ['web/index.html'] : [];
  if (want.has('android')) {
    progress.start('android', 'Android app…');
    made.push(await buildAndroid({ webDir: out, out: root, name: projectName, icon: await makeIcon(192), progress }));
  }

  // 6. desktop apps
  if (desktop.length) made.push(...(await buildApps({ webDir: out, out: root, name: projectName, targets: desktop, progress })));
  if (!want.has('web')) await rm(out, { recursive: true, force: true });
  progress.finish();
  let bytes = 0;
  for (const t of want) bytes += existsSync(join(root, t)) ? (await sizeOf(join(root, t))).bytes : 0;
  return { dir: root, made, bytes };
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * The app icon (made here: no image files): a night-blue square, a pale moon and a dark mountain ridge in front.
 * @param {number} n  size in pixels
 */
async function makeIcon(n) {
  const px = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const v = y / n;
      // sky: dark blue, lighter toward the horizon
      let c = [18 + 40 * v, 26 + 46 * v, 52 + 50 * v];
      // moon
      const dm = Math.hypot(u - 0.68, v - 0.3);
      if (dm < 0.12) c = [226, 220, 196];
      else if (dm < 0.2) c = c.map((k, i) => k + (1 - (dm - 0.12) / 0.08) * [40, 38, 30][i]);
      // two mountain ridges
      const far = 0.62 - 0.18 * Math.max(0, 1 - Math.abs(u - 0.35) * 3.2) - 0.05 * Math.sin(u * 19);
      const near = 0.78 - 0.26 * Math.max(0, 1 - Math.abs(u - 0.72) * 2.6) - 0.03 * Math.sin(u * 31);
      if (v > far) c = [44, 52, 62];
      if (v > near) c = [16, 20, 24];
      const o = (y * n + x) * 4;
      px[o] = c[0];
      px[o + 1] = c[1];
      px[o + 2] = c[2];
      px[o + 3] = 255;
    }
  }
  return new Uint8Array(await encodePng(n, n, px));
}

/** Every file under dir: paths relative to dir with / separators. */
async function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix + e.name;
    if (e.isDirectory()) out.push(...(await listFiles(join(dir, e.name), rel + '/')));
    else out.push(rel);
  }
  return out;
}

/**
 * game.pack: "GPAK", u32 version, u32 length of the table of contents (JSON, UTF-8), the table, padding to 16 bytes,
 * then the files' bytes one after another (each starting at a multiple of 16). Table:
 * { "files": { "assets/world/heightmap.bin": [offset from the start of the data, size], ... } }.
 */
async function writePack(assetsDir, file) {
  const all = (await listFiles(assetsDir)).filter((f) => f !== 'manifest.json');
  const have = new Set(all);
  // a PNG with a .ktx2 twin is only a fallback for the tools: not needed by the game
  const files = all.filter((f) => !(f.endsWith('.png') && have.has(f.replace(/\.png$/, '.ktx2'))));
  const toc = { files: {} };
  let offset = 0;
  const sizes = [];
  for (const f of files) {
    const size = (await stat(join(assetsDir, f))).size;
    toc.files[`assets/${f}`] = [offset, size];
    sizes.push(size);
    offset += Math.ceil(size / 16) * 16;
  }
  const tocBytes = Buffer.from(JSON.stringify(toc), 'utf8');
  const headLen = Math.ceil((12 + tocBytes.length) / 16) * 16;
  const head = Buffer.alloc(headLen);
  head.write(PACK_MAGIC, 0, 'latin1');
  head.writeUInt32LE(PACK_VERSION, 4);
  head.writeUInt32LE(tocBytes.length, 8);
  tocBytes.copy(head, 12);
  const fh = await open(file, 'w');
  try {
    await fh.write(head);
    for (let i = 0; i < files.length; i++) {
      const data = await readFile(join(assetsDir, files[i]));
      await fh.write(data);
      const pad = Math.ceil(sizes[i] / 16) * 16 - sizes[i];
      if (pad) await fh.write(Buffer.alloc(pad));
    }
  } finally {
    await fh.close();
  }
}

async function sizeOf(dir) {
  let files = 0;
  let bytes = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const s = await sizeOf(p);
      files += s.files;
      bytes += s.bytes;
    } else {
      files++;
      bytes += (await stat(p)).size;
    }
  }
  return { files, bytes };
}

// A minimal static file server in PowerShell (System.Net.HttpListener, part of Windows): localhost only, this folder.
const POWERSHELL_SERVER = `# Serves this folder on http://localhost:$PORT$/ and opens the game in the browser. Close this window to stop.
$root = $PSScriptRoot
$port = $PORT$
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$port/")
try { $listener.Start() } catch { Write-Host "Port $port is busy: close the other game window first."; Read-Host "Press Enter"; exit 1 }
$types = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript'; '.css' = 'text/css'; '.json' = 'application/json';
  '.wasm' = 'application/wasm'; '.png' = 'image/png'; '.webp' = 'image/webp'; '.ktx2' = 'image/ktx2'; '.txt' = 'text/plain' }
$url = "http://localhost:$port/"
Write-Host "Game running at $url (close this window to stop)"
if (-not $env:GAME_NO_BROWSER) { Start-Process $url }
while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $res = $ctx.Response
  try {
    $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
    if ($path -eq '') { $path = 'index.html' }
    $file = [System.IO.Path]::GetFullPath((Join-Path $root $path))
    if ($file.StartsWith($root) -and (Test-Path $file -PathType Leaf)) {
      $bytes = [System.IO.File]::ReadAllBytes($file)
      $ext = [System.IO.Path]::GetExtension($file).ToLower()
      $res.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
      $res.StatusCode = 404
    }
  } catch {
    $res.StatusCode = 500
  } finally {
    $res.Close()
  }
}
`;

const PLAY_SH = `#!/bin/sh
# Serves this folder on http://localhost:$PORT$/ and opens the game in the browser (python3). Ctrl+C stops it.
cd "$(dirname "$0")"
URL="http://localhost:$PORT$/"
# opens the browser: Termux on Android (termux-open-url), Linux (xdg-open) or macOS (open)
( sleep 1; (termux-open-url "$URL" || xdg-open "$URL" || open "$URL") >/dev/null 2>&1 ) &
echo "Game running at $URL (Ctrl+C to stop)"
exec python3 -m http.server $PORT$ --bind 127.0.0.1
`;

const README = `$NAME$ (web version)

Phones (Android, iPhone): put this folder on any HTTPS web host (for example GitHub Pages, Netlify, your own server),
open its address in Chrome (Android 12+) or Safari (iOS 26+), then "Add to Home Screen" / "Install app": it starts
full screen like an app.

On the phone itself, without any website: copy this folder to the phone, then in Termux (Android):
  pkg install python   (once)
  cd web && sh play.sh
It serves the game on http://localhost:8080 on the phone and opens it in the browser (localhost needs no HTTPS).

On this PC: double-click "Play (Windows).bat" (a small local web server, nothing to install; close its window to stop),
or ./play.sh on macOS / Linux (python3). Any static web server serving this folder works.
Opening index.html directly (file://) does not work: browsers only run it from a web server (localhost is fine).

Desktop apps (no browser needed) are next to this folder: ../windows, ../linux, ../macos.
`;
