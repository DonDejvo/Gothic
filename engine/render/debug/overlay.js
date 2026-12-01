// Debug panel: stats + settings. Plain DOM, collapsible (tap the title on a phone).

export class DebugOverlay {
  constructor() {
    this.settings = {
      lodFactor: 1.5,
      showLevels: false,
      showGrid: false,
      flatColors: false,
      freezeCulling: false,
      occlusion: true,
      showMap: true,
      speed: 30,
    };

    this.root = document.createElement('div');
    this.root.className = 'debug';
    this.root.innerHTML = `
      <div class="debug-title">debug ▾</div>
      <div class="debug-body">
        <pre class="debug-stats"></pre>
        <label>detail (split if distance &lt; size × <b data-v="lodFactor"></b>)
          <input type="range" min="0.5" max="4" step="0.1" data-k="lodFactor"></label>
        <label>speed <b data-v="speed"></b> m/s
          <input type="range" min="5" max="300" step="5" data-k="speed"></label>
        <label><input type="checkbox" data-k="showLevels"> tint squares by level</label>
        <label><input type="checkbox" data-k="showGrid"> grid lines</label>
        <label><input type="checkbox" data-k="flatColors"> region colors only (no textures)</label>
        <label><input type="checkbox" data-k="freezeCulling"> freeze selection (fly out and look at it)</label>
        <label><input type="checkbox" data-k="occlusion"> object occlusion (Hi-Z)</label>
        <label><input type="checkbox" data-k="showMap"> top-down map</label>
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
    const lines = [`fps        ${fps.toFixed(0)}`, `cpu ms     ${(this.cpuMs / this.frames).toFixed(2)}`];
    for (const [k, v] of Object.entries(values)) lines.push(`${k.padEnd(10)} ${v}`);
    this.statsEl.textContent = lines.join('\n');
    this.frames = 0;
    this.cpuMs = 0;
    this.lastReport = now;
  }
}
