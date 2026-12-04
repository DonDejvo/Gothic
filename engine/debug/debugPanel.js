// Debug panel of the running game (F3, open by default): stats + visualize switches in one small window.
// The heavier tools (profiling, GPU textures, buffers) are in the Profiler window (engine/debug/profilerWindow.js).

import { listResources } from '../gpu/tracker.js';
import { debugView } from '../game/settings.js';
import './debug.css';

/** 1234567 -> "1.23 M" */
export function count(n) {
  if (!Number.isFinite(n)) return '–';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} G`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)} k`;
  return String(Math.round(n));
}

export class DebugPanel {
  /**
   * @param {import('../game/game.js').Game} game
   * @param {HTMLElement} parent
   */
  constructor(game, parent) {
    this.game = game;
    this.open = true;
    this.lastUpdate = 0;
    this.el = document.createElement('div');
    this.el.className = 'game-panel debug-panel';
    this.el.innerHTML = `
      <div class="game-panel-title">Debug <button class="game-close" title="Close (F3)">✕</button></div>
      <table class="debug-stats"></table>
      <h4>Culling</h4>
      <label><input type="checkbox" data-k="occlusion"> Occlusion culling</label>
      <label><input type="checkbox" data-k="freezeCulling"> Freeze culling</label>
      <h4>Terrain</h4>
      <label><input type="checkbox" data-k="showLevels"> LOD levels</label>
      <label><input type="checkbox" data-k="showGrid"> Grid</label>
      <label><input type="checkbox" data-k="flatColors"> Region colors</label>
      <label><input type="checkbox" data-k="showMap"> Minimap</label>
      <h4>Objects</h4>
      <label><input type="checkbox" data-k="showBvh"> BVH nodes</label>
      <label><input type="checkbox" data-k="showObjectBoxes"> Object bounds</label>
      <div class="debug-range">
        <span>Lines</span>
        <input type="number" min="0" max="5000" step="10" data-k="linesFrom"> – <input type="number" min="0" max="5000" step="10" data-k="linesTo"> m
      </div>`;
    parent.append(this.el);
    this.el.querySelector('.game-close')?.addEventListener('click', () => this.toggle());
    this.el.addEventListener('keydown', (e) => e.stopPropagation()); // typing a number must not move the player
    for (const input of this.el.querySelectorAll('input')) {
      const key = input.dataset.k ?? '';
      if (input.type === 'checkbox') {
        input.checked = /** @type {any} */ (debugView)[key];
        input.addEventListener('change', () => (/** @type {any} */ (debugView)[key] = input.checked));
      } else {
        input.value = String(/** @type {any} */ (debugView)[key]);
        input.addEventListener('change', () => {
          const v = Math.max(0, Number(input.value) || 0);
          /** @type {any} */ (debugView)[key] = v;
          input.value = String(v);
        });
      }
    }
  }

  toggle() {
    this.open = !this.open;
    this.el.hidden = !this.open;
  }

  /** Called every game frame; the numbers refresh 4 times per second. */
  update(time) {
    if (!this.open || time - this.lastUpdate < 0.25) return;
    this.lastUpdate = time;
    const s = this.game.stats();
    const rows = [
      ['FPS', s.fps.toFixed(0)],
      ['CPU', `${s.cpuMs.toFixed(2)} ms`],
      ['GPU', !s.gpuSupported ? '–' : Number.isFinite(s.gpuMs) ? `${s.gpuMs.toFixed(2)} ms` : '…'],
      null,
      ['Vertices', count(s.vertices)],
      ['Triangles', count(s.triangles)],
      ['Compute invocations', count(s.computeInvocations)],
      null,
      ...memoryRows(),
    ];
    /** @type {HTMLElement} */ (this.el.querySelector('.debug-stats')).innerHTML = rows
      .map((r) => (r ? `<tr><th>${r[0]}</th><td>${r[1]}</td></tr>` : '<tr class="gap"><td colspan="2"></td></tr>'))
      .join('');
  }
}

/**
 * Memory: GPU = every texture and buffer the engine created (engine/gpu/tracker.js: their sizes added up; the
 * screen's own picture is not in it), JS heap = what the browser reports for JavaScript objects (Chrome only).
 */
function memoryRows() {
  let textures = 0;
  let buffers = 0;
  for (const r of listResources()) {
    if (r.kind === 'texture') textures += r.bytes;
    else buffers += r.bytes;
  }
  const mb = (b) => `${(b / (1 << 20)).toFixed(1)} MB`;
  const rows = [['GPU memory', mb(textures + buffers)]];
  const heap = /** @type {any} */ (performance).memory?.usedJSHeapSize;
  if (heap) rows.push(['JS heap', mb(heap)]);
  return rows;
}
