// Debug panel: stats + settings. Plain DOM, collapsible (tap the title on a phone).

/** width of the stat names column */
const PAD = 17;

export class DebugOverlay {
  constructor() {
    this.settings = {
      lodFactor: 1.5,
      showLevels: false,
      showGrid: false,
      flatColors: false,
      freezeCulling: false,
      occlusion: true,
      showBvh: false,
      showObjectBoxes: false,
      showHiz: false,
      hizLevel: 3,
      showMap: true,
      speed: 30,
    };

    this.root = document.createElement('div');
    this.root.className = 'debug';
    this.root.innerHTML = `
      <div class="debug-title">Debug ▾</div>
      <div class="debug-body">
        <pre class="debug-stats"></pre>
        <h4>Camera</h4>
        <label>Fly speed: <b data-v="speed"></b> m/s
          <input type="range" min="5" max="300" step="5" data-k="speed"></label>
        <h4>Terrain LOD</h4>
        <label>LOD distance factor: <b data-v="lodFactor"></b>
          <small>a tile splits when the camera is closer than its size × this</small>
          <input type="range" min="0.5" max="4" step="0.1" data-k="lodFactor"></label>
        <h4>Culling</h4>
        <label><input type="checkbox" data-k="occlusion"> Occlusion culling (Hi-Z)</label>
        <label><input type="checkbox" data-k="freezeCulling"> Freeze culling <small>keep the current result, fly out and inspect it</small></label>
        <h4>Visualize</h4>
        <label><input type="checkbox" data-k="showLevels"> Terrain LOD levels <small>tint per level</small></label>
        <label><input type="checkbox" data-k="showGrid"> Terrain grid</label>
        <label><input type="checkbox" data-k="flatColors"> Unlit region colors <small>no textures</small></label>
        <label><input type="checkbox" data-k="showBvh"> BVH nodes <small>green inside view, yellow edge leaf, red culled</small></label>
        <label><input type="checkbox" data-k="showObjectBoxes"> Object bounds <small>white mesh, blue impostor, red occluded</small></label>
        <label><input type="checkbox" data-k="showHiz"> Hi-Z mip <b data-v="hizLevel"></b>
          <small>bottom left; gray = farthest depth (white near), blue = sky</small>
          <input type="range" min="0" max="10" step="1" data-k="hizLevel"></label>
        <label><input type="checkbox" data-k="showMap"> Minimap <small>terrain tiles from above</small></label>
      </div>`;
    document.body.append(this.root);

    this.statsEl = /** @type {HTMLElement} */ (this.root.querySelector('.debug-stats'));
    this.root.querySelector('.debug-title')?.addEventListener('click', () => this.root.classList.toggle('collapsed'));

    for (const input of this.root.querySelectorAll('input')) {
      const key = input.dataset.k;
      if (input.type === 'checkbox') {
        input.checked = this.settings[key];
        input.addEventListener('change', () => (this.settings[key] = input.checked));
      } else {
        input.value = String(this.settings[key]);
        input.addEventListener('input', () => {
          this.settings[key] = Number(input.value);
          this.showValues();
        });
      }
    }
    this.showValues();

    this.frames = 0;
    this.cpuMs = 0;
    this.lastReport = performance.now();
  }

  showValues() {
    for (const el of this.root.querySelectorAll('[data-v]')) {
      el.textContent = String(this.settings[/** @type {HTMLElement} */ (el).dataset.v]);
    }
  }

  /**
   * @param {number} cpuMs  time spent in our frame code
   * @param {Record<string, string | number>} values
   */
  update(cpuMs, values) {
    this.frames++;
    this.cpuMs += cpuMs;
    const now = performance.now();
    if (now - this.lastReport < 250) return;
    const fps = (this.frames * 1000) / (now - this.lastReport);
    const lines = [`${'FPS'.padEnd(PAD)} ${fps.toFixed(0)}`, `${'Frame time (CPU)'.padEnd(PAD)} ${(this.cpuMs / this.frames).toFixed(2)} ms`];
    for (const [k, v] of Object.entries(values)) lines.push(`${k.padEnd(PAD)} ${v}`);
    this.statsEl.textContent = lines.join('\n');
    this.frames = 0;
    this.cpuMs = 0;
    this.lastReport = now;
  }
}
