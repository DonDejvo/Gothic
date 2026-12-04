// Desktop apps of the built game (Build Game, user decision: Electron for Windows, Linux, macOS).
//
// Electron = Chromium (WebGPU) + Node in one program. Nothing is compiled: the official prebuilt Electron of each
// platform (downloaded once by @electron/get, then cached) gets our app in its resources/app folder:
//   resources/app/package.json + main.js (the window) + game/ (the web build: index.html, _app/, game.pack)
// The page is served from a private, secure "app://" scheme (module scripts, fetch and WebGPU work; file:// would
// not), straight from the files: no web server.
//
//   Windows: windows/<Name>/<Name>.exe (Electron unpacked, electron.exe renamed). Double-click it.
//   Linux:   linux/<name>-linux-x64.tar.gz, <name>/<name> inside (Unix modes kept, so it stays executable).
//            WebGPU there needs Vulkan: main.js turns it on.
//   macOS:   macos/<name>-macos-{arm64,x64}.zip with <Name>.app: Electron's entries copied as they are (symbolic
//            links and modes kept), renamed, Info.plist with the game's name. Not signed: macOS asks to right-click >
//            Open the first time (signing needs a Mac + an Apple developer account).
// Archives: server/archive.js (Node's zlib; no external tools).

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { entryData, entryMode, newEntry, readZip, unzipTo, writeTarGz, writeZip } from './archive.js';

export const ELECTRON_VERSION = '45.4.1'; // pinned (released 2026-11-19)

/**
 * Electron's zip for one platform (downloaded the first time, then from the cache).
 * @param {(f: number) => void} [onDownload]  0..1 of the download
 */
async function electronZip(platform, arch, onDownload = () => {}) {
  const { downloadArtifact } = await import('@electron/get');
  return downloadArtifact({
    version: ELECTRON_VERSION,
    platform,
    arch,
    artifactName: 'electron',
    downloadOptions: { quiet: true, getProgressCallback: async (p) => onDownload(p.percent) },
  });
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';

/** Our app's files: { path inside resources/app: bytes }. */
async function appFiles(webDir, name) {
  const files = new Map();
  files.set('package.json', Buffer.from(JSON.stringify({ name: slug(name), productName: name, version: '1.0.0', main: 'main.js' }, null, 2) + '\n'));
  files.set('main.js', Buffer.from(MAIN_JS.replaceAll('$NAME$', JSON.stringify(name))));
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (!/\.(bat|ps1|sh)$|^README\.txt$/.test(e.name)) files.set('game/' + relative(webDir, p).split('\\').join('/'), await readFile(p));
    }
  };
  await walk(webDir);
  return files;
}

/**
 * @param {{ webDir: string, out: string, name: string, targets: string[], progress: ReturnType<typeof import('./buildGame.js').makeProgress> }} options
 *   targets: 'windows' | 'linux' | 'macos'
 * @returns {Promise<string[]>}  what was made (paths relative to out)
 */
export async function buildApps({ webDir, out, name, targets, progress }) {
  const made = [];
  const files = await appFiles(webDir, name);
  const root = slug(name);
  // a download (first build only) is the first 70% of its step, the packing the rest
  const dl = (f) => progress.update(f * 0.7);

  // ---- Windows: unpack, put the app in, rename the program
  if (targets.includes('windows')) {
    progress.start('windows', 'Windows app…');
    const dir = join(out, 'windows', name);
    const zip = await electronZip('win32', 'x64', dl);
    progress.update(0.75);
    await unzipTo(await readZip(zip), dir);
    for (const [p, data] of files) {
      const target = join(dir, 'resources', 'app', ...p.split('/'));
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, data);
    }
    await rm(join(dir, `${name}.exe`), { force: true });
    await rename(join(dir, 'electron.exe'), join(dir, `${name}.exe`));
    made.push(`windows/${name}/${name}.exe`);
  }

  // ---- Linux: .tar.gz with everything under <root>/, the program renamed <root>
  if (targets.includes('linux')) {
    progress.start('linux', 'Linux app…');
    const items = [];
    const zip = await electronZip('linux', 'x64', dl);
    progress.update(0.75);
    for (const e of await readZip(zip)) {
      const mode = entryMode(e) || (e.name.endsWith('/') ? 0o040755 : 0o100644);
      const n = e.name === 'electron' ? root : e.name;
      const type = mode & 0o170000;
      if (type === 0o120000) items.push({ name: `${root}/${n}`, mode, link: entryData(e).toString('utf8') });
      else items.push({ name: `${root}/${n}`, mode, data: type === 0o040000 ? undefined : entryData(e) });
    }
    for (const [p, data] of files) items.push({ name: `${root}/resources/app/${p}`, mode: 0o100644, data });
    const file = `linux/${root}-linux-x64.tar.gz`;
    await writeTarGz(join(out, file), items);
    made.push(file);
  }

  // ---- macOS (Apple Silicon + Intel): Electron.app -> <Name>.app, our app in Contents/Resources/app, Info.plist
  // with the game's name
  for (const arch of targets.includes('macos') ? ['arm64', 'x64'] : []) {
    progress.start(`macos-${arch}`, `macOS app (${arch === 'arm64' ? 'Apple Silicon' : 'Intel'})…`);
    const app = `${name}.app`;
    const entries = [];
    const zip = await electronZip('darwin', arch, dl);
    progress.update(0.75);
    for (const e of await readZip(zip)) {
      if (!e.name.startsWith('Electron.app/')) continue;
      const renamed = app + e.name.slice('Electron.app'.length);
      if (e.name === 'Electron.app/Contents/Info.plist') {
        const plist = entryData(e)
          .toString('utf8')
          .replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*/, `$1${xml(name)}`)
          .replace(/(<key>CFBundleName<\/key>\s*<string>)[^<]*/, `$1${xml(name)}`)
          .replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]*/, `$1com.game.${root}`);
        entries.push(newEntry(renamed, Buffer.from(plist, 'utf8'), entryMode(e) || 0o100644));
      } else {
        entries.push({ ...e, name: renamed });
      }
    }
    for (const [p, data] of files) entries.push(newEntry(`${app}/Contents/Resources/app/${p}`, data));
    const file = `macos/${root}-macos-${arch}.zip`;
    await writeZip(join(out, file), entries);
    made.push(file);
  }
  return made;
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

// The app's main process: one window showing the game, served from app://game/ out of resources/app/game.
const MAIN_JS = `// The game's desktop app (made by the engine's Build Game). One window; the page comes from app://game/.
const { app, BrowserWindow, Menu, net, protocol } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const NAME = $NAME$;
const ROOT = path.join(__dirname, 'game');

// a private scheme that behaves like a secure web origin: module scripts, fetch, WebGPU, localStorage
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (process.platform === 'linux') {
  // Chromium has WebGPU on Linux only with Vulkan, behind a switch
  app.commandLine.appendSwitch('enable-unsafe-webgpu');
  app.commandLine.appendSwitch('enable-features', 'Vulkan');
  // the sandbox helper needs root setup that a plain unpacked app doesn't have (Ubuntu 24.04+ refuses to start
  // without it); the app only shows its own files
  app.commandLine.appendSwitch('no-sandbox');
}
app.setName(NAME);

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\\/+/, '') || 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT)) return new Response('', { status: 404 });
    try {
      return await net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('', { status: 404 });
    }
  });
  Menu.setApplicationMenu(null);
  const test = !!process.env.GAME_SELFTEST; // (the engine's build check: load the page hidden, report, quit)
  const win = new BrowserWindow({ width: 1600, height: 900, title: NAME, backgroundColor: '#000000', autoHideMenuBar: true, show: !test });
  if (test) {
    win.webContents.once('did-finish-load', async () => {
      const r = await win.webContents.executeJavaScript(
        "(async () => ({ title: document.title, webgpu: !!(navigator.gpu && (await navigator.gpu.requestAdapter())), pack: (await fetch('game.pack', { method: 'HEAD' })).status }))()",
      );
      console.log('SELFTEST ' + JSON.stringify(r));
      app.exit(0);
    });
  } else {
    win.maximize();
  }
  win.loadURL('app://game/index.html');
});
app.on('window-all-closed', () => app.quit());
`;
