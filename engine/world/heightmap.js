import { gridToFloat32 } from '../io/grid.js';
import { TERRAIN_STEP } from './quadtree.js';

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
    const map = new Heightmap(h.width, h.height, h.spacing, gridToFloat32(grid));
    /** the file's height range (u16 files): the GPU copy uses the same steps, so its heights match exactly */
    map.range = h.type !== 'f32' ? h.range : undefined;
    return map;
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

  /**
   * Height on the terrain exactly as it is drawn at full detail: cells of `step` samples (default TERRAIN_STEP m),
   * cell (i, j) = the triangles (i,j)(i,j+1)(i+1,j) and (i+1,j)(i,j+1)(i+1,j+1) (engine/render/terrainPass.js).
   * Differs from sample() (bilinear) by meters on cliffs; whatever must meet the drawn terrain (cave rims) uses this.
   * @param {number} x
   * @param {number} z
   * @param {number} [step]  samples per cell side
   */
  sampleTriangle(x, z, step = Math.max(1, Math.round(TERRAIN_STEP / this.spacing))) {
    const fx = x / this.spacing / step;
    const fz = z / this.spacing / step;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const i0 = i * step;
    const j0 = j * step;
    if (tx + tz <= 1) {
      const a = this.at(i0, j0);
      return a + (this.at(i0 + step, j0) - a) * tx + (this.at(i0, j0 + step) - a) * tz;
    }
    const d = this.at(i0 + step, j0 + step);
    return d + (this.at(i0, j0 + step) - d) * (1 - tx) + (this.at(i0 + step, j0) - d) * (1 - tz);
  }
}
