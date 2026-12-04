// Top-down view of the selected terrain squares: color = level, white = camera and view direction.

export class QuadtreeMap {
  /**
   * @param {number} worldSize
   * @param {HTMLElement} parent
   */
  constructor(worldSize, parent) {
    this.worldSize = worldSize;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'quadtree-map';
    this.canvas.width = 256;
    this.canvas.height = 256;
    parent.append(this.canvas);
    this.ctx = /** @type {CanvasRenderingContext2D} */ (this.canvas.getContext('2d'));
    this.counter = 0;
  }

  set visible(v) {
    this.canvas.hidden = !v;
  }

  /**
   * @param {Float32Array} squares
   * @param {number} count
   * @param {import('../../camera/camera.js').Camera} camera
   */
  draw(squares, count, camera) {
    if (this.canvas.hidden || this.counter++ % 6 !== 0) return; // ~10 updates per second is plenty
    const { ctx } = this;
    const s = this.canvas.width / this.worldSize;
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    for (let i = 0; i < count; i++) {
      const x = squares[i * 4] * s;
      const z = squares[i * 4 + 1] * s;
      const size = squares[i * 4 + 2] * s;
      const level = squares[i * 4 + 3] % 8; // low 3 bits: level (the rest = coarser neighbors)
      ctx.fillStyle = `hsl(${(level / 7) * 300}, 60%, 40%)`;
      ctx.fillRect(x, z, size, size);
      ctx.strokeStyle = '#000';
      ctx.strokeRect(x + 0.5, z + 0.5, size - 1, size - 1);
    }
    // camera + field of view lines
    const cx = camera.position[0] * s;
    const cz = camera.position[2] * s;
    const fx = camera.forward[0];
    const fz = camera.forward[2];
    const len = Math.hypot(fx, fz) || 1;
    const half = Math.atan(camera.tanHalfFovX);
    const angle = Math.atan2(fz / len, fx / len);
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    for (const a of [angle - half, angle + half]) {
      ctx.moveTo(cx, cz);
      ctx.lineTo(cx + Math.cos(a) * 60, cz + Math.sin(a) * 60);
    }
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillRect(cx - 2, cz - 2, 4, 4);
  }
}
