// Farm buildings: house, barn, windmill. Walk-in: open doorway in the front wall (+z) with stone steps down from it, plank floor 12 cm above the ground, walls
// thick enough to stand, a gable roof (ridge along x). Pure JS.
//
// Origin = the middle of the floor at ground level; footprint x in [-width/2, width/2], z in [-depth/2, depth/2].
//   house:    plaster walls in a timber frame (corner posts, top beams, door posts), windows on both long sides
//   barn:     plank walls, wide doorway, no windows, higher roof
//   mill:     tall square plank tower, sails on the -x gable that turn in the game (vertices flagged FLAG_SPIN:
//             object.wgsl turns them around the axis along x through (y = spin.y, z = spin.z))
// A stone foundation reaches 1 m into the ground (the building stands level on sloped ground), and stone steps lead
// down from the doorway to 1 m below the floor: on flat ground only the top one shows, on a slope more of them.
//
// Exported with the model (builder.interior -> models/models.json): the free floor inside the walls, the floor
// height and the doorway, so Build Geometry can furnish placed buildings (gen/scatter/interior.js).
// Collider: a convex box per wall piece / post / floor (the doorway and windows stay open).

import { FLAG_SPIN, MeshBuilder } from './meshBuilder.js';
import { aabox, box, triangleSlab, wall } from './shapes.js';

const T = 0.22; // wall thickness
const FLOOR = 0.12; // floor top above the ground
const STEP = 0.25; // entrance steps: height of each step (the player climbs up to 0.6 m)
const TREAD = 0.32; // and its depth

/**
 * @param {any} p  resolved building parameters (schemas.js "building")
 * @param {(id: string) => number} layerOf
 */
export function buildBuilding(p, layerOf) {
  const b = new MeshBuilder();
  b.colliderHint = [];
  const solid = (corners) => b.colliderHint.push({ type: 'hullOf', points: corners });
  const tex = (id, tileMeters) => ({ layer: layerOf(id), tileMeters });
  const wallM = tex(p.wallTexture, p.kind === 'house' ? 2 : 1.5);
  const beamM = tex(p.beamTexture, 1.5);
  const w = p.width;
  const d = p.depth;
  const h = p.wallHeight;
  const x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2;
  // darker low inside / near the ground (cheap ambient occlusion)
  const ao = (q) => Math.min(1, 0.55 + 0.45 * Math.min(1, Math.max(0, q[1]) / 2.5));

  // ---- foundation (into the ground) + floor
  solid(aabox(b, [x0 - 0.05, -1, z0 - 0.05], [x1 + 0.05, FLOOR - 0.05, z1 + 0.05], { ...tex(p.foundationTexture, 1.2), ao }));
  solid(aabox(b, [x0 + T, FLOOR - 0.1, z0 + T], [x1 - T, FLOOR, z1 - T], { ...tex(p.floorTexture, 2), ao: () => 0.7, skip: [2] }));

  // ---- entrance steps in front of the doorway, each a block reaching down into the ground
  {
    const sw = Math.min(p.doorWidth, w - 2 * T - 0.4) / 2 + 0.25;
    const stone = { ...tex(p.foundationTexture, 1.2), ao };
    for (let k = 1; FLOOR - k * STEP > -1.1; k++) {
      const top = FLOOR - k * STEP + 0.04;
      solid(aabox(b, [-sw, -1.1, z1 + 0.05 + (k - 1) * TREAD], [sw, top, z1 + 0.05 + k * TREAD], stone));
    }
  }

  // ---- walls: front (+z) with the doorway, back, and the two sides (with windows on a house)
  const y0 = FLOOR - 0.05;
  const wh = h - y0;
  const doorW = Math.min(p.doorWidth, w - 2 * T - 0.4);
  const door = { from: (w - doorW) / 2, to: (w + doorW) / 2, bottom: -1, top: p.doorHeight - y0 + FLOOR };
  const windows = (len) => {
    const n = Math.round(p.windows);
    const out = [];
    for (let i = 0; i < n; i++) {
      const c = ((i + 1) / (n + 1)) * len;
      out.push({ from: c - 0.4, to: c + 0.4, bottom: 1.0, top: 1.7 });
    }
    return out;
  };
  const wm = { ...wallM, ao };
  for (const hull of wall(b, [x0, z1 - T / 2], [x1, z1 - T / 2], y0, wh, T, [door], wm)) solid(hull);
  for (const hull of wall(b, [x0, z0 + T / 2], [x1, z0 + T / 2], y0, wh, T, [], wm)) solid(hull);
  // side walls between the front and back walls; their windows (house) along z
  const sideLen = d - 2 * T;
  for (const x of [x0 + T / 2, x1 - T / 2]) {
    for (const hull of wall(b, [x, z0 + T], [x, z1 - T], y0, wh, T, p.kind === 'house' ? windows(sideLen) : [], wm)) solid(hull);
  }

  // ---- timber frame (house): corner posts, door posts, top beams, all a little proud of the wall
  if (p.kind === 'house') {
    const s = 0.14;
    for (const [x, z] of [[x0, z0], [x0, z1], [x1, z0], [x1, z1]]) {
      solid(aabox(b, [x - s, y0, z - s], [x + s, h, z + s], { ...beamM, ao }));
    }
    const dTop = FLOOR + p.doorHeight;
    for (const x of [-doorW / 2 - s, doorW / 2 + s]) aabox(b, [x - s * 0.7, y0, z1 - s], [x + s * 0.7, dTop + s, z1 + s * 0.4], { ...beamM, ao });
    aabox(b, [-doorW / 2 - 2 * s, dTop, z1 - s], [doorW / 2 + 2 * s, dTop + 2 * s, z1 + s * 0.4], { ...beamM, ao });
    for (const z of [z0, z1]) aabox(b, [x0, h - 0.24, z - s], [x1, h, z + s], { ...beamM, ao });
    for (const x of [x0, x1]) aabox(b, [x - s, h - 0.24, z0], [x + s, h, z1], { ...beamM, ao });
    // a middle rail around the outside (the typical half-timbered look)
    // (the front one stops at the door posts: nothing across the doorway)
    aabox(b, [x0, 0.95, z0 - 0.07], [x1, 1.1, z0 + 0.03], { ...beamM, ao });
    const gap = doorW / 2 + 2 * s;
    aabox(b, [x0, 0.95, z1 - 0.03], [-gap, 1.1, z1 + 0.07], { ...beamM, ao });
    aabox(b, [gap, 0.95, z1 - 0.03], [x1, 1.1, z1 + 0.07], { ...beamM, ao });
  }

  // ---- gable roof: ridge along x at height h + roofHeight; two slabs from the eaves (overhang) to the ridge
  const rh = p.roofHeight;
  const oh = p.overhang;
  const ridge = [0, h + rh, 0];
  const halfX = w / 2 + oh;
  const roofM = { ...tex(p.roofTexture, 2), ao: () => 1 };
  for (const s of [-1, 1]) {
    const eave = [0, h - (oh * rh) / (d / 2), s * (d / 2 + oh)];
    const down = [0, eave[1] - ridge[1], eave[2] - ridge[2]];
    const L = Math.hypot(down[1], down[2]);
    const dir = [0, down[1] / L, down[2] / L]; // down the slope
    const n = [0, Math.abs(dir[2]), -dir[1] * Math.sign(dir[2])]; // square to the slope, pointing up and out
    const th = 0.18;
    const c = [0, (ridge[1] + eave[1]) / 2 + n[1] * th / 2, (ridge[2] + eave[2]) / 2 + n[2] * th / 2];
    // a little past the ridge so the two slabs meet without a gap; u along x (straw rows run along the roof)
    box(b, c, [[halfX, 0, 0], [0, dir[1] * (L / 2 + 0.12), dir[2] * (L / 2 + 0.12)], [0, n[1] * th / 2, n[2] * th / 2]], { ...roofM, uAlong: 0 });
  }
  // gables: triangles over the end walls, up to the roof
  for (const x of [x0 + T / 2, x1 - T / 2]) {
    triangleSlab(b, [[x, h, z0], [x, h, z1], [x, h + rh, 0]], [Math.sign(x), 0, 0], T, [0, 0, 1], { ...wallM, ao });
  }
  // a ridge beam
  aabox(b, [x0 - oh, h + rh - 0.05, -0.12], [x1 + oh, h + rh + 0.2, 0.12], { ...beamM, ao: () => 1 });

  // ---- windmill sails on the -x gable: axle + 4 arms with a cloth sail each, all turning around the axis along x
  // through (y = spin.y, z = spin.z) (object.wgsl)
  if (p.kind === 'mill') {
    const hubY = h + rh * 0.45;
    const hubX = x0 - 0.8;
    b.spin = { y: hubY, z: 0 };
    const spinM = (m) => ({ ...m, flags: FLAG_SPIN, ao: () => 1 });
    aabox(b, [hubX - 0.2, hubY - 0.18, -0.18], [x0 + 0.1, hubY + 0.18, 0.18], spinM(beamM));
    const R = p.sailLength;
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const dir = [0, Math.sin(a), Math.cos(a)];
      const side = [0, Math.cos(a), -Math.sin(a)];
      const at = (r, sd, x) => [hubX + x, hubY + dir[1] * r + side[1] * sd, dir[2] * r + side[2] * sd];
      // the arm: a beam from the hub out
      box(b, at(R / 2, 0, 0.05), [scale3(dir, R / 2), scale3(side, 0.1), [0.08, 0, 0]], { ...spinM(beamM), uAlong: 0 });
      // the sail: a cloth panel beside the arm, from a quarter of the way out to the tip
      const sw = R * 0.22;
      box(b, at(R * 0.62, sw / 2 + 0.1, 0.1), [scale3(dir, R * 0.36), scale3(side, sw / 2), [0.02, 0, 0]], { ...spinM(tex(p.sailTexture, 1)), uAlong: 0 });
    }
  }

  b.interior = {
    floor: [x0 + T + 0.05, z0 + T + 0.05, x1 - T - 0.05, z1 - T - 0.05], // free floor inside the walls (x0, z0, x1, z1)
    y: FLOOR,
    height: h - FLOOR,
    door: { z: z1, from: -doorW / 2, to: doorW / 2 }, // the doorway in the front wall (x range)
  };
  return b;
}

const scale3 = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
