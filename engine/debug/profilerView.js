// Profiler window: Start Profiling -> play -> Stop Profiling -> where the frame time went: two donuts with the
// median time of each part, CPU (our frame code) and GPU (each render / compute pass, timestamp queries).
// Works on the running game (getGame()); stopping the game also stops a recording.

import { donut } from './charts.js';
import './debug.css';

/** GPU passes (engine/render/renderer.js names) -> legend label + kind */
const PASSES = {
  'Foliage placement': ['Foliage placement', 'compute'],
  'Caves': ['Caves', 'render'],
  'Terrain': ['Terrain', 'render'],
  'Hi-Z pyramid': ['Hi-Z depth pyramid (for culling)', 'compute'],
  'Cave culling': ['Cave culling', 'compute'],
  'Object culling': ['Object culling', 'compute'],
  'Objects': ['Objects (trees, rocks, ...)', 'render'],
  'Foliage': ['Foliage (grass, ferns)', 'render'],
  'Sky': ['Sky', 'render'],
  'Water': ['Water', 'render'],
  'Debug drawing': ['Debug boxes', 'render'],
}
/** CPU parts (engine/debug/profiler.js CPU_PARTS) -> legend label */
const CPU_LABELS = { 'Physics + camera': 'Physics & camera', 'Terrain LOD': 'Terrain LOD', 'Render (CPU)': 'Render commands + BVH culling' };
const fmtMs = (v) => (v >= 10 ? v.toFixed(1) : v.toFixed(2));

export class ProfilerView {
  /** @param {() => (import('../game/game.js').Game | null)} getGame  the running game, or null */
  constructor(getGame) {
    this.getGame = getGame;
    /** @type {import('../game/game.js').Game | null} the game being recorded */
    this.recordingGame = null;
    this.el = document.createElement('div');
    this.el.className = 'profiler-view';
    this.el.innerHTML = `
      <div class="debug-row"><button class="debug-rec">Start Profiling</button><span class="debug-note debug-rec-status"></span></div>
      <div class="debug-results"></div>`;
    this.button = /** @type {HTMLButtonElement} */ (this.el.querySelector('.debug-rec'));
    this.status = /** @type {HTMLElement} */ (this.el.querySelector('.debug-rec-status'));
    this.results = /** @type {HTMLElement} */ (this.el.querySelector('.debug-results'));
    this.button.addEventListener('click', () => (this.recordingGame ? this.stop() : this.start()));
    this.timer = setInterval(() => this.tick(), 250);
    this.tick();
  }

  start() {
    const game = this.getGame();
    if (!game?.running) return;
    game.profiler.start();
    this.recordingGame = game;
    this.button.textContent = 'Stop Profiling';
    this.button.classList.add('recording');
    this.results.replaceChildren();
  }

  stop() {
    const game = this.recordingGame;
    this.recordingGame = null;
    this.button.textContent = 'Start Profiling';
    this.button.classList.remove('recording');
    if (game) this.show(game.profiler.stop());
    this.tick();
  }

  tick() {
    const game = this.getGame();
    if (this.recordingGame && !this.recordingGame.running) return this.stop(); // the game stopped
    if (this.recordingGame) this.status.textContent = `Recording… ${((performance.now() - this.recordingGame.profiler.startedAt) / 1000).toFixed(0)} s`;
    else {
      this.button.disabled = !game?.running;
      this.status.textContent = game?.running ? '' : 'Press ▶ Play to profile the game.';
    }
  }

  /**
   * Median time of each part of the frame. CPU: our frame code (+ "Other" = the rest of the median frame).
   * GPU: each pass; the middle shows the median GPU frame (first pass start -> last pass end).
   * @param {import('./profiler.js').ProfileResult} r
   */
  show(r) {
    const out = this.results;
    out.replaceChildren();
    if (!r.frames) {
      out.textContent = 'No frames recorded.';
      return;
    }
    const interval = r.cpu.summary['Frame interval'];
    const head = document.createElement('div');
    head.className = 'debug-summary';
    head.innerHTML = `<span><b>${interval ? (1000 / interval.median).toFixed(0) : '–'}</b> FPS</span><span><b>${r.frames}</b> frames</span><span><b>${r.seconds.toFixed(1)}</b> s</span>`;
    out.append(head);
    const title = (text) => out.append(Object.assign(document.createElement('h4'), { textContent: text }));

    title('CPU');
    const cpu = r.cpu.summary;
    const total = cpu['Frame (CPU total)'].median;
    const parts = Object.entries(CPU_LABELS).filter(([k]) => cpu[k]).map(([k, name]) => ({ name, ms: cpu[k].median }));
    parts.push({ name: 'Other', ms: Math.max(0, total - parts.reduce((s, p) => s + p.ms, 0)) });
    donut(out, parts, { value: `${fmtMs(total)} ms`, label: 'per frame' });

    title('GPU');
    const gpu = r.gpu.summary;
    if (!r.gpuSupported || !gpu['GPU total']) {
      out.append(Object.assign(document.createElement('p'), { className: 'debug-note', textContent: r.gpuSupported ? 'No GPU times arrived.' : 'Not supported by this browser (no timestamp queries).' }));
      return;
    }
    const passes = Object.entries(gpu)
      .filter(([k]) => k !== 'GPU total')
      .map(([k, s]) => ({ name: PASSES[k]?.[0] ?? k, tag: PASSES[k]?.[1], ms: s.median }));
    donut(out, passes, { value: `${fmtMs(gpu['GPU total'].median)} ms`, label: 'per frame' });
  }
}
