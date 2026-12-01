// The player's torch: dynamic light 0, carried at the camera. L toggles it; on touch screens a
// button does the same (pass `withButton`). Off at the start.

export class Torch {
  /** @param {{ withButton?: boolean, on?: boolean }} [options] */
  constructor({ withButton = false, on = false } = {}) {
    this.on = on;
    // warm flame color (linear), and how far it reaches
    this.color = [1.0, 0.62, 0.32];
    this.intensity = 2.2;
    this.range = 18;
    this.enabled = true; // false = keys ignored (e.g. the editor's 3D view is hidden)
    addEventListener('keydown', (e) => {
      const t = /** @type {HTMLElement} */ (e.target);
      if (!this.enabled || e.code !== 'KeyL' || e.repeat || t.closest?.('input, select, textarea')) return;
      this.toggle();
    });
    if (withButton) {
      this.button = document.createElement('button');
      this.button.className = 'torch-button';
      this.button.addEventListener('click', () => this.toggle());
      // touch events on it must not reach the canvas (look / move)
      this.button.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
      document.body.append(this.button);
      this.showState();
    }
  }

  toggle() {
    this.on = !this.on;
    this.showState();
  }

  showState() {
    if (!this.button) return;
    this.button.textContent = this.on ? 'Torch: on' : 'Torch: off';
    this.button.classList.toggle('off', !this.on);
  }

  /**
   * The dynamic light list for this frame (empty when the torch is off).
   * @param {ArrayLike<number>} cameraPos
   */
  lights(cameraPos) {
    return this.on ? [{ pos: cameraPos, range: this.range, color: this.color, intensity: this.intensity }] : [];
  }
}
