// The game on its own page (phones, and later the built game): first a start screen with the graphics settings
// (remembered on this device; the defaults the first time), then ▶ Start loads the open project's exported world
// and runs the shared runtime engine/game/game.js full screen (Game Settings F2 / Debug F3, as in the engine).

import { createDevice, GpuUnsupportedError } from '@engine/gpu/device.js';
import { Game } from '@engine/game/game.js';
import { GRAPHICS_DEFAULTS, loadLocalGraphics, saveLocalGraphics, setGraphics } from '@engine/game/settings.js';
import { renderGraphicsForm } from '@engine/game/graphicsForm.js';
import { installPackFetch, loadPack } from '@engine/io/pack.js';

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const message = $('message');

main().catch((err) => {
  console.error(err);
  $('start').hidden = true;
  message.hidden = false;
  message.textContent =
    err instanceof GpuUnsupportedError
      ? `${err.message}\nUse Chrome on Android 12+, Safari on iOS 26+, or a current desktop browser.`
      : `Error: ${err.message}`;
});

async function main() {
  const gpu = await createDevice(); // first: an unsupported browser gets its message before anything else
  // a built game: all assets in one file (engine/io/pack.js), downloading already while the settings are shown
  let progress = '';
  const pack = loadPack((loaded, total) => {
    const mb = (b) => (b / 1048576).toFixed(0);
    progress = total ? `Loading ${mb(loaded)} / ${mb(total)} MB…` : `Loading ${mb(loaded)} MB…`;
    if (!message.hidden) message.textContent = progress;
  });
  await chooseGraphics();
  message.hidden = false;
  message.textContent = progress || 'Loading…';
  const loaded = await pack;
  const release = loaded ? installPackFetch(loaded) : () => {};
  const game = await Game.load(gpu, $('stage'), { onProgress: (t) => (message.textContent = t) });
  release(); // everything is on the GPU / in the game now: the pack's memory can go
  message.hidden = true;
  Object.assign(globalThis, { game }); // for poking around in the browser console
  game.start();
}

/**
 * Which world this page plays: the project the engine on the PC has open (the backend serves its files; only the
 * PC can open another one). Shown on the start screen; ▶ Start is disabled when there is nothing to play.
 */
async function showProject() {
  const line = $('project');
  const go = /** @type {HTMLButtonElement} */ ($('go'));
  const state = await fetch('/api/state', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!state) return; // no engine backend (a built game): the files are the game's own
  const built = await fetch('/assets/world/heightmap.json', { cache: 'no-store' })
    .then((r) => r.ok && (r.headers.get('content-type') ?? '').includes('json'))
    .catch(() => false);
  if (!state.project) {
    line.textContent = 'No project is open. Open one in the engine on the PC (File > Open Project), then reload this page.';
  } else if (!built) {
    line.textContent = `Project ${state.project.name} has no built world yet. Press Build Geometry in its World Editor on the PC, then reload this page.`;
  } else {
    line.textContent = `Project: ${state.project.name} (the one open in the engine on the PC)`;
    return;
  }
  line.classList.add('problem');
  go.disabled = true;
}

/** The start screen: graphics settings, then ▶ Start. */
function chooseGraphics() {
  void showProject();
  loadLocalGraphics();
  const form = $('graphics');
  const render = () => renderGraphicsForm(form, saveLocalGraphics);
  render();
  $('reset').addEventListener('click', () => {
    setGraphics(GRAPHICS_DEFAULTS);
    saveLocalGraphics();
    render();
  });
  message.hidden = true;
  $('start').hidden = false;
  return new Promise((resolve) => {
    $('go').addEventListener('click', () => {
      $('start').hidden = true;
      // phones: the whole screen, sideways (best effort: browsers may refuse)
      document.documentElement.requestFullscreen?.().catch(() => {});
      /** @type {any} */ (screen.orientation)?.lock?.('landscape').catch(() => {});
      resolve(undefined);
    });
  });
}
