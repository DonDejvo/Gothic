// Hand-placed models (world.json `models`), the furniture inside placed buildings, and fences around fenced areas.
// Runs in the world editor's Build Geometry after the terrain is built; the objects join world/objects.bin.
//
// Placed model: p = position, yaw = where its front (+z of the model: a building's doorway) faces, degrees,
// 0 = north (-z), 90 = east; scale. Its y = the ground (buildings: the HIGHEST ground under the footprint, so the
// floor is never buried; the foundation reaches 1 m down). A model name can be a group (one variant picked per
// object by a hash of its id) or one variant.
//
// Furnishing (models recipe `furnish` on the building's entry): rules
//   { model, place: 'corner' | 'wall' | 'center', count: n | [min, max], chairs?: { model, count } }
// filled in order, each piece in a free spot of the building's floor (models.json `interior`, from the generator):
//   corner: back (-z) against one wall, a side against the other; wall: back against a wall anywhere along it;
//   center: in the room's middle part, turned along x or z; `chairs` around it, facing it.
// Never in the doorway (+ 1.5 m in front of it), never overlapping (boxes in room space, a few cm apart).
//
// Singles: areas whose terrain type has `single: [{ model }]` get exactly ONE of each such model (a field: one
// scarecrow), at a hashed spot inside the area at least 5 m from its edge and off paths, turned randomly.
//
// Fences: areas whose terrain type has `fence: { model }` get fence sections (one section = the model, along its +x,
// `length` from its bounds) along their curved outline, evenly spaced (each scaled a little to fit), with a gap
// where a path / river crosses the outline.

import { createRng, hash2 } from '../../engine/math/rng.js';
import { distanceToSegment, pointInPolygon } from '../../engine/math/polygon.js';
import { curvedWorld } from '../recipes/curved.js';

export const PLACED_GENERATOR = 'placed@2'; // 2: terrain type `single` (one model per area)

/** model name (group or id) -> model indices */
function variantsOf(models) {
  const v = new Map();
  models.forEach((m, i) => {
    for (const key of new Set([m.group ?? m.id, m.id])) {
      if (!v.has(key)) v.set(key, []);
      v.get(key).push(i);
    }
  });
  return v;
}

/** a number from a string (seeds per placed object) */
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** turn (x, z) by angle a: the game's rotateYaw (engine/shaders/common/objects.wgsl) */
const turn = (x, z, a) => [Math.cos(a) * x - Math.sin(a) * z, Math.sin(a) * x + Math.cos(a) * z];

/**
 * @param {any} world  world.json
 * @param {{ id: string, group?: string, bounds: number[], interior?: any }[]} models  exported variants (index = model
 *   index in objects.bin)
 * @param {Record<string, any[]>} furnish  per model group: its furnishing rules
 * @param {(x: number, z: number) => number} groundAt
 * @returns {{ data: number[], count: number, perModel: Record<string, number>, buildings: number[][][], warnings: string[] }}
 *   buildings = footprints (4 corners x, z) of placed models with an interior (scatter and grass keep out)
 */
export function placeModels(world, models, furnish, groundAt) {
  const variants = variantsOf(models);
  const out = [];
  const perModel = {};
  const warnings = [];
  const buildings = [];
  const push = (x, y, z, yaw, scale, index) => {
    out.push(round2(x), round2(y), round2(z), round3(yaw), round3(scale), index, 0, 0);
    const m = models[index];
    const key = m.group ?? m.id;
    perModel[key] = (perModel[key] ?? 0) + 1;
  };
  const pick = (name, seed) => {
    const list = variants.get(name);
    return list ? list[Math.floor(hash2(seed, 7, 13) * list.length) % list.length] : -1;
  };

  for (const pm of world.models ?? []) {
    const seed = hashString(pm.id);
    const index = pick(pm.model, seed);
    if (index < 0) {
      warnings.push(`model "${pm.id}": "${pm.model}" is not exported (model lab: Export Selected)`);
      continue;
    }
    const m = models[index];
    const b = m.bounds;
    const s = pm.scale ?? 1;
    const a = ((pm.yaw ?? 0) * Math.PI) / 180 + Math.PI; // front (+z) toward the yaw direction
    const toWorld = (lx, lz) => {
      const [dx, dz] = turn(lx * s, lz * s, a);
      return [pm.p[0] + dx, pm.p[2] + dz];
    };
    const corners = [[b[0], b[2]], [b[3], b[2]], [b[3], b[5]], [b[0], b[5]]].map(([x, z]) => toWorld(x, z));
    let y = groundAt(pm.p[0], pm.p[2]);
    if (m.interior) {
      for (const [x, z] of corners) y = Math.max(y, groundAt(x, z));
      buildings.push(corners);
    }
    push(pm.p[0], y, pm.p[2], a, s, index);

    // furniture inside
    const rules = m.interior ? furnish[m.group ?? m.id] : null;
    if (!rules?.length) continue;
    for (const f of furnishRoom(m.interior, rules, (name) => {
      const list = variants.get(name);
      return list ? list.map((i) => models[i].bounds) : null;
    }, createRng(seed))) {
      const fi = variants.get(f.model)?.[f.variant];
      if (fi === undefined) continue;
      const [wx, wz] = toWorld(f.x, f.z);
      push(wx, y + m.interior.y * s, wz, a + f.yaw, s, fi);
    }
  }
  return { data: out, count: out.length / 8, perModel, buildings, warnings };
}

/**
 * Furniture positions on one building's floor, in model space.
 * @param {{ floor: number[], door: { z: number, from: number, to: number } }} room
 * @param {any[]} rules
 * @param {(name: string) => number[][] | null} boundsOf  bounds of each variant of a model name, or null (not exported)
 * @param {() => number} rng
 * @returns {{ model: string, variant: number, x: number, z: number, yaw: number }[]}
 */
export function furnishRoom(room, rules, boundsOf, rng) {
  const [x0, z0, x1, z1] = room.floor;
  const taken = [[room.door.from - 0.4, z1 - 1.5, room.door.to + 0.4, z1 + 1]]; // the doorway and the way in
  const out = [];
  const R = (a, b) => a + (b - a) * rng();
  const countOf = (c) => (Array.isArray(c) ? Math.floor(R(c[0], c[1] + 1)) : (c ?? 1));
  /** the piece's box in room space at (x, z) turned by yaw (multiples of 90 degrees) */
  const boxAt = (b, x, z, yaw) => {
    const pts = [[b[0], b[2]], [b[3], b[5]]].map(([px, pz]) => turn(px, pz, yaw));
    return [x + Math.min(pts[0][0], pts[1][0]), z + Math.min(pts[0][1], pts[1][1]), x + Math.max(pts[0][0], pts[1][0]), z + Math.max(pts[0][1], pts[1][1])];
  };
  const free = (r) => r[0] >= x0 - 1e-3 && r[1] >= z0 - 1e-3 && r[2] <= x1 + 1e-3 && r[3] <= z1 + 1e-3 && taken.every((t) => r[0] >= t[2] + 0.05 || r[2] <= t[0] - 0.05 || r[1] >= t[3] + 0.05 || r[3] <= t[1] - 0.05);
  // walls: outward normal (where the piece's back goes), the yaw that turns the piece's back (-z) onto it
  const walls = [
    { n: [0, -1], yaw: 0 }, // back wall (z0)
    { n: [0, 1], yaw: Math.PI }, // front wall (z1, has the doorway)
    { n: [-1, 0], yaw: -Math.PI / 2 }, // x0
    { n: [1, 0], yaw: Math.PI / 2 }, // x1
  ];
  const tryPlace = (name, b, variant, cands) => {
    for (const [x, z, yaw] of cands) {
      const r = boxAt(b, x, z, yaw);
      if (!free(r)) continue;
      taken.push(r);
      out.push({ model: name, variant, x, z, yaw });
      return { x, z, yaw, r };
    }
    return null;
  };
  for (const rule of rules) {
    const all = boundsOf(rule.model);
    if (!all) continue;
    const n = countOf(rule.count);
    for (let k = 0; k < n; k++) {
      const variant = Math.floor(rng() * all.length) % all.length;
      const b = all[variant];
      const cands = [];
      for (let t = 0; t < 24; t++) {
        if (rule.place === 'center') {
          const yaw = rng() < 0.5 ? 0 : Math.PI / 2;
          const r = boxAt(b, 0, 0, yaw);
          const mx = (x1 - x0) / 2 - (r[2] - r[0]) / 2 - 0.8; // keep room to walk around it
          const mz = (z1 - z0) / 2 - (r[3] - r[1]) / 2 - 0.8;
          if (mx < 0 || mz < 0) continue;
          cands.push([(x0 + x1) / 2 + R(-mx, mx) * 0.6, (z0 + z1) / 2 + R(-mz, mz) * 0.6, yaw]);
        } else {
          const w = walls[Math.floor(rng() * 4)];
          const r = boxAt(b, 0, 0, w.yaw);
          // the piece's back touches the wall: its box edge on the wall side sits on the wall
          const along = (lo, hi, half0, half1) => {
            if (rule.place === 'corner') return rng() < 0.5 ? lo - half0 + 0.02 : hi - half1 - 0.02;
            return R(lo - half0, hi - half1);
          };
          if (w.n[1] !== 0) {
            const z = w.n[1] < 0 ? z0 - r[1] + 0.02 : z1 - r[3] - 0.02;
            cands.push([along(x0, x1, r[0], r[2]), z, w.yaw]);
          } else {
            const x = w.n[0] < 0 ? x0 - r[0] + 0.02 : x1 - r[2] - 0.02;
            cands.push([x, along(z0, z1, r[1], r[3]), w.yaw]);
          }
        }
      }
      const placed = tryPlace(rule.model, b, variant, cands);
      if (placed && rule.chairs) {
        // chairs along the table's long sides, facing it
        const cAll = boundsOf(rule.chairs.model);
        if (!cAll) continue;
        const cn = countOf(rule.chairs.count);
        const r = placed.r;
        const alongX = r[2] - r[0] >= r[3] - r[1];
        const spots = [];
        for (const side of [-1, 1]) {
          for (const f of [-0.25, 0.25]) {
            if (alongX) spots.push([(r[0] + r[2]) / 2 + f * (r[2] - r[0]), side < 0 ? r[1] - 0.3 : r[3] + 0.3, [0, -side]]);
            else spots.push([side < 0 ? r[0] - 0.3 : r[2] + 0.3, (r[1] + r[3]) / 2 + f * (r[3] - r[1]), [-side, 0]]);
          }
        }
        for (let c = 0; c < Math.min(cn, spots.length); c++) {
          const [x, z, dir] = spots.splice(Math.floor(rng() * spots.length), 1)[0];
          const cv = Math.floor(rng() * cAll.length) % cAll.length;
          // the chair's front (+z) toward the table: turn (0, 1) onto dir
          tryPlace(rule.chairs.model, cAll[cv], cv, [[x, z, Math.atan2(-dir[0], dir[1])]]);
        }
      }
    }
  }
  return out;
}

/**
 * Fence sections along the outlines of areas whose terrain type has `fence`.
 * @param {any} world
 * @param {any} terrainTypes
 * @param {{ id: string, group?: string, bounds: number[] }[]} models
 * @param {(x: number, z: number) => number} groundAt
 */
export function placeFences(world, terrainTypes, models, groundAt) {
  const variants = variantsOf(models);
  const types = new Map((terrainTypes.types ?? []).map((t) => [t.id, t]));
  const curved = curvedWorld(world);
  const lines = curved.lines ?? [];
  const out = [];
  let count = 0;
  const warnings = [];
  for (const area of curved.areas ?? []) {
    const fence = types.get(area.type)?.fence;
    if (!fence) continue;
    const list = variants.get(fence.model);
    if (!list) {
      warnings.push(`area "${area.id}": fence model "${fence.model}" is not exported`);
      continue;
    }
    const b = models[list[0]].bounds;
    const L = Math.max(0.5, b[3] + b[0]); // post to post: the bounds minus a post radius at each end
    // the outline, closed, as one polyline with lengths
    const pts = [...area.polygon, area.polygon[0]];
    let total = 0;
    const acc = [0];
    for (let i = 1; i < pts.length; i++) acc.push((total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])));
    const n = Math.max(3, Math.round(total / L));
    const at = (d) => {
      let i = 1;
      while (i < acc.length - 1 && acc[i] < d) i++;
      const t = (d - acc[i - 1]) / Math.max(acc[i] - acc[i - 1], 1e-9);
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    };
    for (let k = 0; k < n; k++) {
      const A = at((k / n) * total);
      const B = at(((k + 1) / n) * total);
      const mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
      // a gap where a path / river crosses
      const crossed = lines.some((l) => {
        for (let i = 0; i + 1 < l.points.length; i++) if (distanceToSegment(mid[0], mid[1], l.points[i], l.points[i + 1]) < l.width / 2 + 1) return true;
        return false;
      });
      if (crossed) continue;
      const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
      const yaw = Math.atan2(B[1] - A[1], B[0] - A[0]); // the section's +x along A -> B
      const y = Math.min(groundAt(A[0], A[1]), groundAt(B[0], B[1]));
      const index = list[Math.floor(hash2(k, area.id.length, 31) * list.length) % list.length];
      out.push(round2(A[0]), round2(y), round2(A[1]), round3(yaw), round3(len / L), index, 0, 0);
      count++;
    }
  }
  return { data: out, count, warnings };
}

/**
 * One model per area for each `single` rule of the area's terrain type.
 * @param {any} world
 * @param {any} terrainTypes
 * @param {{ id: string, group?: string }[]} models
 * @param {(x: number, z: number) => number} groundAt
 */
export function placeSingles(world, terrainTypes, models, groundAt) {
  const variants = variantsOf(models);
  const types = new Map((terrainTypes.types ?? []).map((t) => [t.id, t]));
  const curved = curvedWorld(world);
  const lines = curved.lines ?? [];
  const out = [];
  const warnings = [];
  for (const area of curved.areas ?? []) {
    const rules = types.get(area.type)?.single ?? [];
    rules.forEach((rule, ri) => {
      const list = variants.get(rule.model);
      if (!list) return warnings.push(`area "${area.id}": model "${rule.model}" is not exported`);
      const poly = area.polygon;
      const xs = poly.map((p) => p[0]);
      const zs = poly.map((p) => p[1]);
      const seed = hashString(`${area.id}/${ri}`);
      const edgeDist = (x, z) => Math.min(...poly.map((p, k) => distanceToSegment(x, z, p, poly[(k + 1) % poly.length])));
      const onLine = (x, z) => lines.some((l) => l.points.some((p, i) => i + 1 < l.points.length && distanceToSegment(x, z, p, l.points[i + 1]) < l.width / 2 + 2));
      let spot = null;
      for (let t = 0; t < 64 && !spot; t++) {
        const x = Math.min(...xs) + hash2(t, 1, seed) * (Math.max(...xs) - Math.min(...xs));
        const z = Math.min(...zs) + hash2(t, 2, seed) * (Math.max(...zs) - Math.min(...zs));
        if (pointInPolygon(x, z, poly) && edgeDist(x, z) >= 5 && !onLine(x, z)) spot = [x, z];
      }
      if (!spot) return warnings.push(`area "${area.id}": no room for "${rule.model}" (5 m from the edge, off paths)`);
      const index = list[Math.floor(hash2(3, 4, seed) * list.length) % list.length];
      out.push(round2(spot[0]), round2(groundAt(spot[0], spot[1])), round2(spot[1]), round3(hash2(5, 6, seed) * Math.PI * 2), 1, index, 0, 0);
    });
  }
  return { data: out, count: out.length / 8, warnings };
}

const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;
