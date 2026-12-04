// The player's torch: dynamic light 0, carried at the camera. Off at the start. The game toggles it
// (L key, on-screen button).

export class Torch {
  /** @param {{ on?: boolean }} [options] */
  constructor({ on = false } = {}) {
    this.on = on;
    // warm flame color (linear), and how far it reaches
    this.color = [1.0, 0.62, 0.32];
    this.intensity = 2.2;
    this.range = 18;
  }

  toggle() {
    this.on = !this.on;
  }

  /**
   * The dynamic light list for this frame (empty when the torch is off).
   * @param {ArrayLike<number>} cameraPos
   */
  lights(cameraPos) {
    return this.on ? [{ pos: cameraPos, range: this.range, color: this.color, intensity: this.intensity }] : [];
  }
}
