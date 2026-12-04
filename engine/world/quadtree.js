// Terrain quadtree: picks which squares to draw and at which size.
//
// Level 0 is the whole world (one 2048 m square). Each level splits every square into 4,
// down to the smallest squares (32 m). Every square is drawn with the same 17x17 grid mesh,
// so a 32 m square has 2 m between vertices and a 2048 m square has 128 m (the heightmap keeps its 1 m samples:
// lighting / texturing still use them per pixel, only the mesh skips every other one).
//
// Per frame: start at the root; if the camera is close compared to the square's size, split
// it into 4 children and look at each; otherwise draw it. Squares outside the view are dropped
// along the way, together with everything inside them.
//
// Cracks: where a square touches a bigger (coarser) neighbor, the shared edge has more vertices on
// the small square's side. Those extra vertices would sit at their own heightmap height, the big
// square's edge is a straight line between its vertices: a gap opens. So after choosing the squares we
// record, per square and side, how many levels coarser the neighbor there is; the vertex shader then
// moves that side's in-between vertices onto the neighbor's vertices (terrain.wgsl). No skirts.

import { OUTSIDE, testBox } from '../math/frustum.js';

export const GRID_CELLS = 16; // cells per square side (17x17 vertices)
export const MIN_SQUARE = 32; // meters, the smallest square
/** Meters between vertices of the full-detail terrain mesh (the smallest squares). Everything that must meet the
 * drawn terrain exactly (physics, cave rims, the cave field's ground) uses triangles of this size. */
export const TERRAIN_STEP = MIN_SQUARE / GRID_CELLS;

/**
 * The 4th instance float: level (3 bits) + for the west, east, north, south side how many levels coarser
 * the neighbor is (3 bits each). Whole numbers below 2^15: exact in a float.
 * @param {number} level
 * @param {number[]} edges  [west, east, north, south]
 */
export function packSquareInfo(level, edges) {
  return level + 8 * (edges[0] + 8 * edges[1] + 64 * edges[2] + 512 * edges[3]);
}

/** @returns {{ level: number, edges: number[] }} */
export function unpackSquareInfo(v) {
  return { level: v % 8, edges: [0, 1, 2, 3].map((k) => Math.floor(v / 8 / 8 ** k) % 8) };
}

export class TerrainQuadtree {
  /**
   * @param {import('./heightmap.js').Heightmap} heightmap
   * @param {{ rootSize?: number, minSize?: number }} [options]
   */
  constructor(heightmap, { rootSize = 2048, minSize = MIN_SQUARE } = {}) {
    this.rootSize = rootSize;
    this.minSize = minSize;
    this.levelCount = Math.log2(rootSize / minSize) + 1;
    if (!Number.isInteger(this.levelCount)) throw new Error('rootSize / minSize must be a power of two');

    /** Lowest / highest terrain height inside each square, per level: the min/max pyramid. */
    this.minY = [];
    this.maxY = [];
    this.buildMinMax(heightmap);

    this.stats = { visited: 0, culled: 0, tooFar: 0, count: 0 };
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
   * @param {Float32Array} out      4 floats per square: x, z, size, packed level + edges (see packSquareInfo)
   * @param {number} [maxDistance]  render distance: squares farther than this (closest point) are skipped
   * @returns {number} squares written
   */
  select(cameraPos, planes, planeCount, lodFactor, out, maxDistance = Infinity) {
    this.stats.visited = 0;
    this.stats.culled = 0;
    this.stats.tooFar = 0;
    this._maxDist = maxDistance;
    this.stats.count = 0;
    this._cam = cameraPos;
    this._planes = planes;
    this._planeCount = planeCount;
    this._lod = lodFactor;
    this._out = out;
    this._max = Math.floor(out.length / 4);
    this.visit(0, 0, 0, (1 << planeCount) - 1);
    this.markCoarserNeighbors(out, this.stats.count);
    return this.stats.count;
  }

  /**
   * For every chosen square and each of its 4 sides: how many levels coarser the neighbor across that
   * side is (0 = same or finer, or not drawn). Packed with the level into the 4th float.
   * A grid of the smallest cells remembers which level covers each cell, then every square looks at the
   * cell just outside each of its sides (a coarser neighbor covers that whole side, so one cell is enough).
   */
  markCoarserNeighbors(out, count) {
    const n = this.rootSize / this.minSize; // smallest cells per side
    if (!this._cells || this._cells.length !== n * n) this._cells = new Uint8Array(n * n);
    const cells = this._cells;
    cells.fill(0); // 0 = not drawn this frame, else level + 1
    for (let s = 0; s < count; s++) {
      const i0 = out[s * 4] / this.minSize;
      const j0 = out[s * 4 + 1] / this.minSize;
      const m = out[s * 4 + 2] / this.minSize;
      const v = out[s * 4 + 3] + 1;
      for (let j = j0; j < j0 + m; j++) cells.fill(v, j * n + i0, j * n + i0 + m);
    }
    for (let s = 0; s < count; s++) {
      const i0 = out[s * 4] / this.minSize;
      const j0 = out[s * 4 + 1] / this.minSize;
      const m = out[s * 4 + 2] / this.minSize;
      const level = out[s * 4 + 3];
      const diff = (i, j) => {
        if (i < 0 || j < 0 || i >= n || j >= n) return 0; // world edge
        const v = cells[j * n + i];
        return v === 0 ? 0 : Math.max(0, level - (v - 1));
      };
      // west (-x), east (+x), north (-z), south (+z)
      out[s * 4 + 3] = packSquareInfo(level, [diff(i0 - 1, j0), diff(i0 + m, j0), diff(i0, j0 - 1), diff(i0, j0 + m)]);
    }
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
    if (dist > this._maxDist) {
      this.stats.tooFar++;
      return;
    }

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
