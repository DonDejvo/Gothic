import { gridToFloat32 } from '../io/grid.js';

/** CPU copy of the terrain heights. Same values as the GPU texture. */
export class Heightmap {
  /**
   * @param {number} width   samples per row
   * @param {number} height  rows
   * @param {number} spacing meters between samples
   * @param {Float32Array} data
   */
  constructor(width, height, spacing, data) {
    this.width = width;
    this.height = height;
    this.spacing = spacing;
    this.data = data;
  }

  /** @param {{ header: import('../io/grid.js').GridHeader, data: ArrayLike<number> }} grid */
  static fromGrid(grid) {
    const h = grid.header;
    return new Heightmap(h.width, h.height, h.spacing, gridToFloat32(grid));
  }

  /** Height at sample (i, j), clamped to the edges. */
  at(i, j) {
    i = i < 0 ? 0 : i >= this.width ? this.width - 1 : i;
    j = j < 0 ? 0 : j >= this.height ? this.height - 1 : j;
    return this.data[j * this.width + i];
  }

  /** Height at world (x, z), bilinear between the 4 surrounding samples. */
  sample(x, z) {
    const fx = x / this.spacing;
    const fz = z / this.spacing;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const a = this.at(i, j) + (this.at(i + 1, j) - this.at(i, j)) * tx;
    const b = this.at(i, j + 1) + (this.at(i + 1, j + 1) - this.at(i, j + 1)) * tx;
    return a + (b - a) * tz;
  }
}
