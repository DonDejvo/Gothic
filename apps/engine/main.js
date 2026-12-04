// The engine shell: one page with the File menu, the tool tabs (World Editor, Texture Lab, Model Lab) and
// Save. Works on the project the backend has open (server/api.js). Each tool is mounted the first time its tab
// is opened and then kept alive (switching tabs keeps unsaved edits and GPU state).
//
// Tool modules export `mount(root, ctx)` -> { save(), isModified(), show(), hide() } (see ToolContext below).
// A tool's work area is a dock layout of windows (ui/dock.js, ctx.createDock); the engine windows (Texture
// Viewer, Buffer Viewer, Profiler) can be docked in every tool and move into the tool that is shown. The Window
// menu shows / hides the windows of the shown tool.
// The engine remembers (server-side engine state): the open project, recent projects, the last tool, the
// graphics settings, each tool's small view state (ctx.uiState) and each tool's window layout.

import { openBuildDialog } from './buildDialog.js';
import { createDevice, GpuUnsupportedError } from '@engine/gpu/device.js';
import { setGraphics } from '@engine/game/settings.js';
import { running } from '@engine/game/running.js';
import { TextureViewer } from '@engine/debug/textureViewer.js';
import { BufferViewer } from '@engine/debug/bufferViewer.js';
import { ProfilerView } from '@engine/debug/profilerView.js';
import { Dock } from '@ui/dock.js';
import { openFolderDialog } from './folderDialog.js';
import { ask, showMessage } from './dialogs.js';

const TOOLS = {
  'world-editor': { name: 'World Editor', load: () => import('../world-editor/main.js') },
  'texture-lab': { name: 'Texture Lab', load: () => import('../texture-lab/main.js') },
  'model-lab': { name: 'Model Lab', load: () => import('../model-lab/main.js') },
  settings: { name: 'Settings', load: () => import('./settingsPage.js'), noProject: true },
};

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @typedef {object} ToolHandle
 * @property {() => Promise<void>} save
 * @property {() => boolean} isModified
 * @property {() => void} [show]
 * @property {() => void} [hide]
 */

/**
 * @typedef {object} ToolContext
 * @property {{ device: GPUDevice, format: GPUTextureFormat, features: Set<string> }} gpu  shared by all tools and the game
 * @property {Record<string, any>} uiState  the tool's remembered view state (as last saved with saveUiState)
 * @property {(state: Record<string, any>) => void} saveUiState  remember the view state (debounced)
 * @property {() => void} modifiedChanged  call when isModified() may have changed (updates Save*)
 * @property {() => boolean} isActive  true while the tool's tab is shown
 * @property {(host: HTMLElement, windows: { id: string, title: string, el: HTMLElement, cell: string, visible: boolean }[], defaultLayout: any[]) => Dock} createDock
 *   the tool's dock layout in `host` (+ the engine windows), remembered by the engine
 */

const shell = {
  /** @type {any} engine state from GET /api/state */
  state: null,
  /** @type {Awaited<ReturnType<typeof createDevice>> | null} */
  gpu: null,
  /** @type {Map<string, { root: HTMLElement, handle: ToolHandle | null, mounting: Promise<void> | null, dock: Dock | null }>} */
  tools: new Map(),
  /** engine windows, created with the GPU device: { id, title, el } */
  engineWindows: /** @type {{ id: string, title: string, el: HTMLElement }[]} */ ([]),
  current: '',
};

main().catch(fatal);

async function main() {
  shell.state = await api('GET', '/api/state');
  setGraphics(shell.state.graphics);
  setupMenu();
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      if (shell.state.project) void saveAll();
    }
  }, { capture: true });
  addEventListener('beforeunload', (e) => {
    if (anyModified()) e.preventDefault(); // the browser asks "leave the page?"
  });

  const project = shell.state.project;
  document.title = project ? `${project.name} · Engine` : 'Engine';
  $('project-name').innerHTML = project ? `<b>${escapeHtml(project.name)}</b> · ${escapeHtml(project.path)}` : '';
  for (const el of document.querySelectorAll('[data-needs-project]')) /** @type {HTMLButtonElement} */ (el).disabled = !project;
  for (const b of $('tool-tabs').querySelectorAll('button')) {
    b.disabled = !project && !TOOLS[/** @type {HTMLElement} */ (b).dataset.tool ?? '']?.noProject;
    b.addEventListener('click', () => showTool(/** @type {HTMLElement} */ (b).dataset.tool ?? ''));
  }
  renderRecent();
  if (!project) {
    $('welcome').hidden = false;
    $('tools').hidden = true;
    if (shell.state.missing) $('welcome-note').textContent = `The last project was not found: ${shell.state.missing}`;
    return;
  }
  await showTool(TOOLS[shell.state.tool] ? shell.state.tool : 'world-editor');
}

// ---------------------------------------------------------------- tools

async function showTool(id) {
  if (!TOOLS[id] || id === shell.current) return;
  const prev = shell.tools.get(shell.current);
  if (prev) {
    prev.root.hidden = true;
    prev.handle?.hide?.();
  }
  shell.current = id;
  if (!shell.state.project) {
    $('welcome').hidden = true;
    $('tools').hidden = false;
  }
  for (const b of $('tool-tabs').querySelectorAll('button')) b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.tool === id);
  void api('PATCH', '/api/state', { tool: id }).catch(() => {});

  let entry = shell.tools.get(id);
  if (!entry) {
    const root = document.createElement('div');
    root.className = `tool tool-${id}`;
    $('tools').append(root);
    entry = { root, handle: null, mounting: null, dock: null };
    shell.tools.set(id, entry);
    const e = entry;
    entry.mounting = (async () => {
      try {
        shell.gpu ??= await createDevice();
        createEngineWindows();
        const mod = await TOOLS[id].load();
        e.handle = await mod.mount(root, toolContext(id));
      } catch (err) {
        console.error(err);
        root.innerHTML = '';
        const box = document.createElement('div');
        box.className = 'fatal';
        box.style.position = 'absolute';
        box.textContent = err instanceof GpuUnsupportedError ? err.message : `${TOOLS[id].name} failed to start:\n${err.message ?? err}`;
        root.append(box);
      }
    })();
  }
  entry.root.hidden = false;
  await entry.mounting;
  if (shell.current !== id) return;
  entry.dock?.render(); // the engine windows move into this tool's layout
  entry.handle?.show?.();
}

/** Texture Viewer, Buffer Viewer, Profiler: one instance each, docked in whichever tool is shown. */
function createEngineWindows() {
  if (shell.engineWindows.length) return;
  const device = /** @type {any} */ (shell.gpu).device;
  shell.engineWindows = [
    { id: 'textures', title: 'Texture Viewer', el: new TextureViewer(device).el },
    { id: 'buffers', title: 'Buffer Viewer', el: new BufferViewer().el },
    { id: 'profiler', title: 'Profiler', el: new ProfilerView(() => running.game).el },
  ];
}

/** @returns {ToolContext} */
function toolContext(id) {
  let timer = 0;
  return {
    gpu: /** @type {any} */ (shell.gpu),
    uiState: shell.state.tools?.[id] ?? {},
    saveUiState(state) {
      clearTimeout(timer);
      timer = window.setTimeout(() => void api('PATCH', '/api/state', { tools: { [id]: state } }).catch(() => {}), 500);
    },
    modifiedChanged: updateSaveButton,
    isActive: () => shell.current === id,
    createDock(host, windows, defaultLayout) {
      let saveTimer = 0;
      const dock = new Dock(host, {
        // engine windows start hidden; shown, they open at the bottom of the tool's main column ("c-main")
        windows: [...windows, ...shell.engineWindows.map((w) => ({ ...w, cell: '', col: 'c-main', visible: false }))],
        defaultLayout,
        state: shell.state.layouts?.[id] ?? null,
        onChange(state) {
          clearTimeout(saveTimer);
          saveTimer = window.setTimeout(() => void api('PATCH', '/api/state', { layouts: { [id]: state } }).catch(() => {}), 400);
        },
      });
      const entry = shell.tools.get(id);
      if (entry) entry.dock = dock;
      return dock;
    },
  };
}

function anyModified() {
  return [...shell.tools.values()].some((t) => t.handle?.isModified());
}

function updateSaveButton() {
  const modified = anyModified();
  // File > Save shows * while something is unsaved
  const item = /** @type {HTMLElement} */ (document.querySelector('[data-cmd="save"]'));
  item.firstChild.textContent = modified ? 'Save* ' : 'Save ';
}

/** Save every tool with unsaved changes. */
async function saveAll() {
  document.body.classList.add('busy');
  try {
    for (const [id, t] of shell.tools) {
      if (!t.handle?.isModified()) continue;
      try {
        await t.handle.save();
      } catch (err) {
        console.error(err);
        await showMessage(`Saving failed (${TOOLS[id].name})`, String(err.message ?? err));
        return false;
      }
    }
    return true;
  } finally {
    document.body.classList.remove('busy');
    updateSaveButton();
  }
}

// ---------------------------------------------------------------- File menu

function setupMenu() {
  const menu = $('file-menu');
  $('file-button').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
  });
  addEventListener('click', () => (menu.hidden = true));
  // Window menu: the shown tool's windows, a check mark = visible
  const winMenu = $('window-menu');
  $('window-button').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = true;
    const dock = shell.tools.get(shell.current)?.dock;
    winMenu.replaceChildren(
      ...(dock
        ? dock.list().map((w) => {
            const b = document.createElement('button');
            b.innerHTML = `<span>${w.visible ? '✓' : '\u2003'} ${escapeHtml(w.title)}</span>`;
            b.addEventListener('click', () => {
              winMenu.hidden = true;
              dock.toggle(w.id);
            });
            return b;
          })
        : [Object.assign(document.createElement('div'), { className: 'empty', textContent: 'No windows' })]),
    );
    winMenu.hidden = !winMenu.hidden;
  });
  addEventListener('click', () => (winMenu.hidden = true));
  for (const b of document.querySelectorAll('[data-cmd]')) {
    b.addEventListener('click', () => {
      menu.hidden = true;
      void command(/** @type {HTMLElement} */ (b).dataset.cmd ?? '');
    });
  }
}

async function command(cmd) {
  if (cmd === 'save') await saveAll();
  else if (cmd === 'new') {
    const r = await openFolderDialog('new', shell.state.project?.path);
    if (r && (await leaveProject())) await switchProject('/api/project/new', { parent: r.path, name: r.name });
  } else if (cmd === 'open') {
    const r = await openFolderDialog('open', shell.state.project?.path);
    if (r && (await leaveProject())) await switchProject('/api/project/open', { path: r.path });
  } else if (cmd === 'build') {
    // unsaved edits are not in the exported assets: they are saved before the build starts
    await openBuildDialog({ beforeBuild: async () => !anyModified() || (await saveAll()) });
  } else if (cmd === 'settings') {
    await showTool('settings');
  }
}

/** Before switching projects: save / discard unsaved changes, or cancel. */
async function leaveProject() {
  if (!anyModified()) return true;
  const choice = await ask('Unsaved changes', 'The open project has unsaved changes.', ['Cancel', 'Discard', 'Save']);
  if (choice === 'Save') return saveAll();
  return choice === 'Discard';
}

async function switchProject(url, body) {
  try {
    await api('POST', url, body);
  } catch (err) {
    await showMessage('Project', String(err.message ?? err));
    return;
  }
  for (const t of shell.tools.values()) if (t.handle) t.handle.isModified = () => false; // already asked
  location.reload(); // fresh tools and GPU state for the new project
}

function renderRecent() {
  const items = (shell.state.recent ?? []).filter((r) => r.path !== shell.state.project?.path);
  const make = () =>
    items.map((r) => {
      const b = document.createElement('button');
      b.disabled = !r.name;
      b.title = r.name ? r.path : `Not found: ${r.path}`;
      b.innerHTML = `${escapeHtml(r.name ?? '(missing)')}<span class="recent-path">${escapeHtml(r.path)}</span>`;
      b.addEventListener('click', async () => {
        $('file-menu').hidden = true;
        if (await leaveProject()) await switchProject('/api/project/open', { path: r.path });
      });
      return b;
    });
  const empty = () => Object.assign(document.createElement('div'), { className: 'empty', textContent: 'None' });
  $('recent-list').replaceChildren(...(items.length ? make() : [empty()]));
  $('welcome-recent').replaceChildren(...(items.length ? make() : [empty()]));
}

// ---------------------------------------------------------------- helpers

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `${method} ${url} failed (${res.status})`);
  return data;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

function fatal(err) {
  console.error(err);
  $('fatal').hidden = false;
  $('fatal').textContent = `Error: ${err.message ?? err}\n\nThe engine needs its backend: npm run dev (or npm run build + npm start).`;
}
