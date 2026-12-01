// Water surfaces: lakes (areas with `water`) and rivers (lines with `water`) -> ONE mesh for the game
// (content/assets/world/water.mesh, drawn with one draw call). Runs in the world editor's "Build geometry"
// on the CPU, after the terrain, because the water needs the final ground heights.
//
// Lake (area.water = { height, waves }):
//   A flat surface at `height`, made of 4 m grid cells. The area's border is the middle of its blend zone,
//   so the real shoreline (where the ground rises above the water) can lie up to edge/2 outside it:
//   cells are kept up to LAKE_MARGIN + edge/2 outside the polygon. Cells where the ground is above the water
//   everywhere are dropped (nothing would be visible there, and every hidden water pixel costs time).
//   The rest of the overlap is hidden by the terrain itself (depth test): that IS the shoreline.
//
// River (line.water = { depth, speed, reverse }):
//   A ribbon along the line, level across, half width = width/2 + edge + 0.5 m (a bit wider than the bed,
//   so it meets the banks; the banks hide the rest). Surface height along the river:
//     bed height at the centre line (final terrain) + depth,
//     but never above the LOWER bank top (ground at width/2 + edge on each side) - 0.2 m: where the valley
//     slopes across the river, a level surface would otherwise spill over the low bank,
//     smoothed, and never rising in the flow direction (water doesn't flow uphill; a bump in the bed is
//     simply covered by the terrain).
//   Flow: from the first point to the last (`reverse` flips it). Where the surface drops steeply
//   (crossing into a lower area: the area blend makes a steep step) the vertices get "foam" -> waterfall.
//
// Vertex (28 bytes, docs/formats.md "world/water"):
//   position f32x3 | uv f32x2 (meters: lakes = world x, z; rivers = across, along the flow incl. drops)
//   | speed f32 (texture meters/s along +v; lakes 0) | params unorm8x4 (foam, waves, 1 = river, fall)
//   Rivers: v counts the distance along the flow, but on a fall each meter counts only 1/4 (FALL_STRETCH): the
//   ripple/foam pattern is stretched 4x along the fall = streaks of falling water. Done here, once, so the pattern
//   stays continuous where the river turns into a fall (stretching per pixel in the shader squeezed it there).
//   foam = white water amount (waterfall, then fading out over FOAM_AFTER meters in the pool below, and fading
//   in over FOAM_BEFORE meters above the brink); fall = 0..1 how much this is a falling sheet (opaque, fast).

import { Semantic } from '../../engine/io/mesh.js';
import { distanceToSegment, pointInPolygon } from '../../engine/math/polygon.js';
import { curvedWorld } from '../recipes/curved.js';

export const WATER_GENERATOR = 'water@5'; // 5: curved outlines and rivers, 4: triangles sorted by height, 3: falls fit the gorge (narrowed to the rock, pushed off the face) // 2: never below the bed, foam fades in/out, fall in params.w, stretch in v
export const WATER_STRIDE = 28;
/** lake grid cell size, meters */
export const LAKE_CELL = 4;
/** extra meters of lake surface outside (polygon + edge/2) */
export const LAKE_MARGIN = 2;
/** river samples along the line, meters */
export const RIVER_STEP = 2;
/** surface slope (drop per meter along the river) where foam starts / is full: ~15° .. ~35° */
export const FOAM_FROM = 0.27;
export const FOAM_TO = 0.7;
/** foam fades in over this many meters above a fall and out over FOAM_AFTER below it */
export const FOAM_BEFORE = 8;
export const FOAM_AFTER = 30;
/** a fall is pushed this many meters forward (downstream), off the rock face behind it */
export const FALL_PUSH = 1.5;
/** on a fall, one meter of water = this many meters of texture (pattern stretched along the fall) */
export const FALL_STRETCH = 0.25;

/** Default settings when water is switched on in the editor. */
export const LAKE_DEFAULTS = { height: 0, waves: 0.3 };
export const RIVER_DEFAULTS = { depth: 1.5, speed: 1.5, reverse: false };

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Distance from (x, z) to the polygon's outline; 0 inside. */
export function distanceOutside(x, z, poly) {
  if (pointInPolygon(x, z, poly)) return 0;
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distanceToSegment(x, z, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

class Builder {
  constructor() {
    this.v = [];
    this.i = [];
    this.count = 0;
  }
  /** @returns {number} vertex index */
  add(x, y, z, u, v, speed, foam, waves, river, fall = 0) {
    this.v.push([x, y, z, u, v, speed, foam, waves, river, fall]);
    return this.count++;
  }
  tri(a, b, c) {
    this.i.push(a, b, c);
  }
}

/**
 * Lake surface of one area.
 * @param {Builder} out
 * @param {any} area
 * @param {(x: number, z: number) => number} groundAt
 * @param {number} size  world size (cells are clipped to it)
 */
function buildLake(out, area, groundAt, size) {
  const { height, waves } = { ...LAKE_DEFAULTS, ...area.water };
  const reach = (area.edge ?? 0) / 2 + LAKE_MARGIN;
  const xs = area.polygon.map((p) => p[0]);
  const zs = area.polygon.map((p) => p[1]);
  const C = LAKE_CELL;
  const x0 = Math.max(0, Math.floor((Math.min(...xs) - reach) / C));
  const z0 = Math.max(0, Math.floor((Math.min(...zs) - reach) / C));
  const x1 = Math.min(size / C, Math.ceil((Math.max(...xs) + reach) / C));
  const z1 = Math.min(size / C, Math.ceil((Math.max(...zs) + reach) / C));
  const corners = new Map(); // shared corner vertices: "i,j" -> index
  const corner = (i, j) => {
    const key = i * 65536 + j;
    let k = corners.get(key);
    if (k === undefined) {
      k = out.add(i * C, height, j * C, i * C, j * C, 0, 0, waves, 0);
      corners.set(key, k);
    }
    return k;
  };
  const halfDiag = C * Math.SQRT1_2;
  for (let j = z0; j < z1; j++) {
    for (let i = x0; i < x1; i++) {
      const cx = (i + 0.5) * C;
      const cz = (j + 0.5) * C;
      if (distanceOutside(cx, cz, area.polygon) > reach + halfDiag) continue;
      // lowest ground in the cell: the heightmap is bilinear between 1 m samples, so its lowest point in
      // the cell is one of the samples
      let low = Infinity;
      for (let z = j * C; z <= (j + 1) * C && low >= height; z++) for (let x = i * C; x <= (i + 1) * C; x++) low = Math.min(low, groundAt(x, z));
      if (low >= height) continue; // ground above the water everywhere: nothing to see
      const a = corner(i, j);
      const b = corner(i + 1, j);
      const c = corner(i + 1, j + 1);
      const d = corner(i, j + 1);
      // counter-clockwise seen from above (+y)
      out.tri(a, d, c);
      out.tri(a, c, b);
    }
  }
}

/** Points every `step` meters along the polyline (always including both ends). */
export function resample(points, step) {
  const out = [[points[0][0], points[0][1]]];
  for (let k = 1; k < points.length; k++) {
    const [ax, az] = points[k - 1];
    const [bx, bz] = points[k];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.round(len / step));
    for (let s = 1; s <= n; s++) out.push([ax + ((bx - ax) * s) / n, az + ((bz - az) * s) / n]);
  }
  return out;
}

/** how far below the lower bank top the surface stays, meters */
export const BANK_FREEBOARD = 0.2;

/**
 * Water surface height along the river (in flow order): bed + depth, capped by the banks, smoothed,
 * never rising, but always at least min(0.5 m, depth / 2) above the bed (the smoothing reaches over the brink
 * of a fall and would otherwise pull the surface into the rock where the slope starts).
 * @param {number[]} bed  ground height at the centre of each sample
 * @param {number} depth
 * @param {number[]} [bank]  lower bank top at each sample (none = no cap)
 */
export function riverProfile(bed, depth, bank) {
  const n = bed.length;
  const R = 3; // smoothing: average over +-3 samples (+-6 m)
  const want = bed.map((b, k) => Math.min(b + depth, bank ? bank[k] - BANK_FREEBOARD : Infinity));
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    let c = 0;
    for (let q = Math.max(0, k - R); q <= Math.min(n - 1, k + R); q++) {
      s += want[q];
      c++;
    }
    out[k] = Math.min(s / c, want[k]);
    if (k > 0) out[k] = Math.min(out[k], out[k - 1]);
  }
  const floor = Math.min(0.5, depth / 2);
  for (let k = 0; k < n; k++) out[k] = Math.max(out[k], bed[k] + floor);
  return out;
}

/**
 * How much each sample is a falling sheet (0..1), from how steeply the surface drops (over +-2 samples).
 * @param {number[]} surface
 * @param {number} step  meters between samples
 */
export function riverFall(surface, step) {
  const n = surface.length;
  return surface.map((_, k) => {
    const a = Math.max(0, k - 2);
    const b = Math.min(n - 1, k + 2);
    if (b === a) return 0;
    const slope = (surface[a] - surface[b]) / ((b - a) * step);
    return smoothstep(FOAM_FROM, FOAM_TO, slope);
  });
}

/**
 * White water: the fall itself, fading in over FOAM_BEFORE m above it and out over FOAM_AFTER m below it
 * (the churned pool under a waterfall). Smooth both ways, no jump from calm water to full foam.
 * @param {number[]} fall  from riverFall
 * @param {number} step
 */
export function riverFoam(fall, step) {
  const n = fall.length;
  const before = Math.ceil(FOAM_BEFORE / step);
  const after = Math.ceil(FOAM_AFTER / step);
  return fall.map((_, k) => {
    let f = 0;
    for (let j = Math.max(0, k - after); j <= Math.min(n - 1, k + before); j++) {
      const d = (k - j) * step; // > 0: the fall at j is upstream of k
      const w = d >= 0 ? 1 - d / FOAM_AFTER : 1 + d / FOAM_BEFORE;
      f = Math.max(f, fall[j] * smoothstep(0, 1, w));
    }
    return f;
  });
}

/**
 * River ribbon of one line.
 * @param {Builder} out
 * @param {any} line
 * @param {(x: number, z: number) => number} groundAt
 */
function buildRiver(out, line, groundAt) {
  const { depth, speed, reverse } = { ...RIVER_DEFAULTS, ...line.water };
  const pts = resample(reverse ? [...line.points].reverse() : line.points, RIVER_STEP);
  const n = pts.length;
  // direction at each sample, from the neighbours 2 samples away (smooth across corners of the line)
  const dirs = pts.map((_, k) => {
    const a = pts[Math.max(0, k - 2)];
    const b = pts[Math.min(n - 1, k + 2)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  });
  const bankAt = line.width / 2 + (line.edge ?? 0);
  const bank = pts.map(([x, z], k) => {
    const [dx, dz] = dirs[k];
    return Math.min(groundAt(x - dz * bankAt, z + dx * bankAt), groundAt(x + dz * bankAt, z - dx * bankAt));
  });
  const surface = riverProfile(
    pts.map((p) => groundAt(p[0], p[1])),
    depth,
    bank,
  );
  const fall = riverFall(surface, RIVER_STEP);
  const foam = riverFoam(fall, RIVER_STEP);
  const half = bankAt + 0.5;
  const ACROSS = [-1, 0, 1];
  let along = 0;
  let prev = -1;
  /**
   * Falls: the gorge is only as wide as the river bed, its walls rise steeply on both sides. A full-width sheet
   * would stick deep into those walls, so on a fall each side ends where the rock rises above the water
   * (scanned outward in 0.5 m steps), blended by `fall` so calm water keeps its full width.
   */
  const sideWidth = (cx, cz, dx, dz, y, s, f) => {
    if (f <= 0) return half;
    let free = 0; // last distance where the water is still above the ground
    for (let t = 0.5; t <= half && groundAt(cx - dz * t * s, cz + dx * t * s) < y - 0.1; t += 0.5) free = t;
    return half + (Math.max(0.5, free) - half) * smoothstep(0, 0.3, f); // fully fitted from fall 0.3 on
  };
  for (let k = 0; k < n; k++) {
    const [dx, dz] = dirs[k];
    // falls: pushed forward, off the face behind them
    const push = FALL_PUSH * fall[k];
    const cx = pts[k][0] + dx * push;
    const cz = pts[k][1] + dz * push;
    const sides = [sideWidth(cx, cz, dx, dz, surface[k], -1, fall[k]), 0, sideWidth(cx, cz, dx, dz, surface[k], 1, fall[k])];
    // texture distance along the flow: real 3D distance, shrunk on falls (= pattern stretched into streaks)
    const stretch = 1 + (FALL_STRETCH - 1) * fall[k];
    if (k > 0) along += Math.hypot(pts[k][0] - pts[k - 1][0], surface[k] - surface[k - 1], pts[k][1] - pts[k - 1][1]) * (1 + (FALL_STRETCH - 1) * (fall[k] + fall[k - 1]) / 2);
    // falling water is 3x faster; speed in texture meters per second
    const v = speed * (1 + 2 * fall[k]) * stretch;
    const first = out.count;
    ACROSS.forEach((s, i) => {
      // across the river: flow direction turned 90° in the ground plane, (-dz, dx)
      const w = sides[i] * s;
      out.add(cx - dz * w, surface[k], cz + dx * w, w, along, v, foam[k], 0, 1, fall[k]);
    });
    if (prev >= 0) {
      for (let c = 0; c < ACROSS.length - 1; c++) {
        const p0 = prev + c;
        const p1 = prev + c + 1;
        const q0 = first + c;
        const q1 = first + c + 1;
        out.tri(p0, q0, q1);
        out.tri(p0, q1, p1);
      }
    }
    prev = first;
  }
}

/**
 * @param {any} world  world.json
 * @param {(x: number, z: number) => number} groundAt  final terrain height
 * @returns {{ mesh: import('../../engine/io/mesh.js').MeshData | null, lakes: number, rivers: number, triangles: number }}
 *   mesh null = no water in the world
 */
export function buildWater(recipeWorld, groundAt) {
  const world = curvedWorld(recipeWorld); // areas and lines as their smooth curves
  const out = new Builder();
  const size = world.size ?? 2048;
  let lakes = 0;
  let rivers = 0;
  for (const a of world.areas ?? []) {
    if (!a.water) continue;
    buildLake(out, a, groundAt, size);
    lakes++;
  }
  for (const l of world.lines ?? []) {
    if (!l.water) continue;
    buildRiver(out, l, groundAt);
    rivers++;
  }
  if (!out.i.length) return { mesh: null, lakes, rivers, triangles: 0 };
  const indices = sortByHeight(out.i, out.v);

  const data = new ArrayBuffer(out.count * WATER_STRIDE);
  const f = new Float32Array(data);
  const u8 = new Uint8Array(data);
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  out.v.forEach(([x, y, z, u, v, speed, foam, waves, river, fall], k) => {
    const o = (k * WATER_STRIDE) / 4;
    f.set([x, y, z, u, v, speed], o);
    u8.set([Math.round(foam * 255), Math.round(waves * 255), river ? 255 : 0, Math.round(fall * 255)], k * WATER_STRIDE + 24);
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.min(bounds[2], z);
    bounds[3] = Math.max(bounds[3], x);
    bounds[4] = Math.max(bounds[4], y);
    bounds[5] = Math.max(bounds[5], z);
  });
  const mesh = {
    vertexCount: out.count,
    vertexStride: WATER_STRIDE,
    attributes: [
      { semantic: Semantic.position, format: /** @type {const} */ ('float32x3'), offset: 0 },
      { semantic: Semantic.uv, format: /** @type {const} */ ('float32x2'), offset: 12 },
      { semantic: Semantic.waterSpeed, format: /** @type {const} */ ('float32'), offset: 20 },
      { semantic: Semantic.waterParams, format: /** @type {const} */ ('unorm8x4'), offset: 24 },
    ],
    vertexData: u8,
    indices: out.count < 65536 ? new Uint16Array(indices) : new Uint32Array(indices),
    bounds: /** @type {[number, number, number, number, number, number]} */ (bounds),
  };
  return { mesh, lakes, rivers, triangles: out.i.length / 3 };
}

/**
 * Draw order of the triangles: lowest first (by the average height of their 3 corners).
 * Water is blended without writing depth, so where two water surfaces overlap on screen the one drawn LAST
 * shows. Looking down a river where it turns into a waterfall, the river surface is above (and in front of) the
 * fall, so it must come after it; in general higher water is the nearer one when you look at it from above.
 * Sorted once here, so the game never sorts.
 * @param {number[]} idx  3 per triangle
 * @param {number[][]} verts  [x, y, z, ...]
 */
export function sortByHeight(idx, verts) {
  const tris = [];
  for (let i = 0; i < idx.length; i += 3) tris.push([idx[i], idx[i + 1], idx[i + 2], verts[idx[i]][1] + verts[idx[i + 1]][1] + verts[idx[i + 2]][1]]);
  tris.sort((a, b) => a[3] - b[3]);
  return tris.flatMap((t) => [t[0], t[1], t[2]]);
}

/**
 * Is (x, z) under a lake? (scatter skips such spots: no trees in the water)
 * @param {any[]} lakeAreas  areas with `water`
 */
export function underLake(lakeAreas, x, z, ground) {
  for (const a of lakeAreas) {
    const height = a.water.height ?? 0;
    if (ground >= height) continue;
    if (distanceOutside(x, z, a.polygon) <= (a.edge ?? 0) / 2 + LAKE_MARGIN) return true;
  }
  return false;
}
