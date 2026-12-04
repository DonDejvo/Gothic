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
   * Height on the terrain exactly as it is drawn: the 1 m cell (i, j) is the triangles (i,j)(i,j+1)(i+1,j) and
   * (i+1,j)(i,j+1)(i+1,j+1) (engine/render/terrainPass.js). Differs from sample() (bilinear) by meters on cliffs;
   * whatever must meet the drawn terrain (cave rims) uses this.
   */
  sampleTriangle(x, z) {
    const fx = x / this.spacing;
    const fz = z / this.spacing;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    if (tx + tz <= 1) {
      const a = this.at(i, j);
      return a + (this.at(i + 1, j) - a) * tx + (this.at(i, j + 1) - a) * tz;
    }
    const d = this.at(i + 1, j + 1);
    return d + (this.at(i, j + 1) - d) * (1 - tx) + (this.at(i + 1, j) - d) * (1 - tz);
  }
}
