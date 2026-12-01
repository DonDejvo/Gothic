// Uniform grid ("spatial hash") for fast "what is near here / inside this rectangle" questions.
//
// The plane is cut into square cells (e.g. 32 m). Every item is stored in each cell its bounding
// box touches. A query visits only the cells its rectangle touches, so the cost depends on how much
// is nearby, not on how much exists in total. Example: 50 000 vertices spread over a 2 km map and a
// click with a 10 m search radius -> 1-4 cells -> a few dozen vertices checked instead of 50 000.

export class SpatialGrid {
  /** @param {number} cellSize */
  constructor(cellSize) {
    this.cell = cellSize;
    /** @type {Map<number, any[]>} */
    this.cells = new Map();
    this.stamp = 0;
  }

  key(i, j) {
    return i * 100003 + j;
  }

  /** Store an item under its bounding box. */
  insert(item, minX, minZ, maxX, maxZ) {
    const c = this.cell;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++) {
      for (let j = Math.floor(minZ / c); j <= Math.floor(maxZ / c); j++) {
        const k = this.key(i, j);
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push(item);
      }
    }
  }

  /**
   * Call fn once for every item whose cells overlap the rectangle (a candidate: the caller does
   * the exact test). Items spanning several cells are reported only once.
   */
  query(minX, minZ, maxX, maxZ, fn) {
    const c = this.cell;
    const stamp = ++this.stamp;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++) {
      for (let j = Math.floor(minZ / c); j <= Math.floor(maxZ / c); j++) {
        const list = this.cells.get(this.key(i, j));
        if (!list) continue;
        for (const item of list) {
          if (item.__stamp === stamp) continue;
          item.__stamp = stamp;
          fn(item);
        }
      }
    }
  }
}

/**
 * Does the segment a-b touch the rectangle? (Liang-Barsky clipping: walk along the segment as
 * t goes 0..1 and narrow down the part of t that is inside all four sides.)
 */
export function segmentHitsRect(ax, az, bx, bz, x0, z0, x1, z1) {
  const dx = bx - ax;
  const dz = bz - az;
  const p = [-dx, dx, -dz, dz];
  const q = [ax - x0, x1 - ax, az - z0, z1 - az];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false; // parallel to this side and outside it
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}
