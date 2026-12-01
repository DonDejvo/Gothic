// Terrain quadtree: picks which squares to draw and at which size.
//
// Level 0 is the whole world (one 2048 m square). Each level splits every square into 4,
// down to the smallest squares (32 m). Every square is drawn with the same 33x33 grid mesh,
// so a 32 m square has 1 m between vertices and a 2048 m square has 64 m.
//
// Per frame: start at the root; if the camera is close compared to the square's size, split
// it into 4 children and look at each; otherwise draw it. Squares outside the view are dropped
// along the way, together with everything inside them.

import { OUTSIDE, testBox } from '../math/frustum.js';

export const GRID_CELLS = 32; // cells per square side (33x33 vertices)

export class TerrainQuadtree {
  /**
   * @param {import('./heightmap.js').Heightmap} heightmap
   * @param {{ rootSize?: number, minSize?: number }} [options]
   */
  constructor(heightmap, { rootSize = 2048, minSize = 32 } = {}) {
    this.rootSize = rootSize;
    this.minSize = minSize;
    this.levelCount = Math.log2(rootSize / minSize) + 1;
    if (!Number.isInteger(this.levelCount)) throw new Error('rootSize / minSize must be a power of two');

    /** Lowest / highest terrain height inside each square, per level: the min/max pyramid. */
    this.minY = [];
    this.maxY = [];
    this.buildMinMax(heightmap);

    this.stats = { visited: 0, culled: 0, count: 0 };
  }

  /** Leaves: scan their samples. Every other level: combine the 4 children. */
  buildMinMax(hm) {
    const leafLevel = this.levelCount - 1;
    const n = 1 << leafLevel;
    const samples = this.minSize / hm.spacing;
    const lo = new Float32Array(n * n);
    const hi = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let mn = Infinity;
        let mx = -Infinity;
        for (let y = j * samples; y <= (j + 1) * samples; y++) {
          for (let x = i * samples; x <= (i + 1) * samples; x++) {
            const h = hm.at(x, y);
            if (h < mn) mn = h;
            if (h > mx) mx = h;
          }
        }
        lo[j * n + i] = mn;
        hi[j * n + i] = mx;
      }
    }
    this.minY[leafLevel] = lo;
    this.maxY[leafLevel] = hi;

    for (let level = leafLevel - 1; level >= 0; level--) {
      const m = 1 << level;
      const clo = this.minY[level + 1];
      const chi = this.maxY[level + 1];
      const plo = new Float32Array(m * m);
      const phi = new Float32Array(m * m);
      for (let j = 0; j < m; j++) {
        for (let i = 0; i < m; i++) {
          const c = 2 * j * (2 * m) + 2 * i; // top-left child index
          const c2 = c + 2 * m; // child row below
          plo[j * m + i] = Math.min(clo[c], clo[c + 1], clo[c2], clo[c2 + 1]);
          phi[j * m + i] = Math.max(chi[c], chi[c + 1], chi[c2], chi[c2 + 1]);
        }
      }
      this.minY[level] = plo;
      this.maxY[level] = phi;
    }
  }

  /**
   * Choose the squares to draw.
   * @param {ArrayLike<number>} cameraPos
   * @param {Float32Array} planes   from extractPlanes; pass planeCount 0 to disable culling
   * @param {number} planeCount
   * @param {number} lodFactor      split when distance < size * lodFactor
   * @param {Float32Array} out      4 floats per square: x, z, size, level
   * @returns {number} squares written
   */
  select(cameraPos, planes, planeCount, lodFactor, out) {
    this.stats.visited = 0;
    this.stats.culled = 0;
    this.stats.count = 0;
    this._cam = cameraPos;
    this._planes = planes;
    this._planeCount = planeCount;
    this._lod = lodFactor;
    this._out = out;
    this._max = Math.floor(out.length / 4);
    this.visit(0, 0, 0, (1 << planeCount) - 1);
    return this.stats.count;
  }

  visit(level, i, j, mask) {
    const n = 1 << level;
    const size = this.rootSize / n;
    const x = i * size;
    const z = j * size;
    const k = j * n + i;
    const minY = this.minY[level][k];
    const maxY = this.maxY[level][k];
    this.stats.visited++;

    if (mask !== 0) {
      // mask 0 = parent was fully inside the view: no need to test this square
      mask = testBox(this._planes, this._planeCount, mask, x, minY, z, x + size, maxY, z + size);
      if (mask === OUTSIDE) {
        this.stats.culled++;
        return;
      }
    }

    // distance from the camera to the closest point of the square's box
    const c = this._cam;
    const dx = Math.max(x - c[0], 0, c[0] - (x + size));
    const dy = Math.max(minY - c[1], 0, c[1] - maxY);
    const dz = Math.max(z - c[2], 0, c[2] - (z + size));
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (level < this.levelCount - 1 && dist < size * this._lod) {
      const ci = i * 2;
      const cj = j * 2;
      this.visit(level + 1, ci, cj, mask);
      this.visit(level + 1, ci + 1, cj, mask);
      this.visit(level + 1, ci, cj + 1, mask);
      this.visit(level + 1, ci + 1, cj + 1, mask);
      return;
    }

    if (this.stats.count >= this._max) return;
    const o = this.stats.count * 4;
    this._out[o] = x;
    this._out[o + 1] = z;
    this._out[o + 2] = size;
    this._out[o + 3] = level;
    this.stats.count++;
  }
}
