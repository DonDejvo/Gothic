// Farm furniture, props and fences. Pure JS. Origins at the bottom middle; "front" = +z.
//
//   furniture: bed (long along x, head at -x), table, chair (seat faces +z, backrest at -z), bench, stove (masonry,
//              fire opening at the front, chimney at the back). Back side (-z) = the side that goes against a wall
//              when Build Geometry furnishes a house (gen/scatter/placed.js). Chest and cabinet: closed (no lid / doors
//              that open), a dark band / handle texture for the fittings.
//   prop:      straw bale, grain sack, scarecrow
//   fence:     one section along +x from 0 to `length`: a post at each end, two split-log rails between them.
//              Build Geometry chains sections along fenced areas (gen/scatter/fence.js).
// Colliders: one convex box per piece of furniture / prop; fence = capsules for posts and rails.

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, tube } from './meshBuilder.js';
import { aabox, box } from './shapes.js';

const aoFloor = (q) => Math.min(1, 0.6 + 0.4 * Math.min(1, Math.max(0, q[1]) / 0.8));

/** One convex box around everything built so far (a piece of furniture the player bumps into). */
function hullAround(b) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < b.vertexCount; v++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], b.positions[v * 3 + k]);
      hi[k] = Math.max(hi[k], b.positions[v * 3 + k]);
    }
  }
  const pts = [];
  for (const x of [lo[0], hi[0]]) for (const y of [Math.max(0, lo[1]), hi[1]]) for (const z of [lo[2], hi[2]]) pts.push([x, y, z]);
  return [{ type: 'hullOf', points: pts }];
}

/**
 * @param {any} p  resolved furniture parameters
 * @param {(id: string) => number} layerOf
 */
export function buildFurniture(p, layerOf) {
  const b = new MeshBuilder();
  const wood = { layer: layerOf(p.woodTexture), tileMeters: 1, ao: aoFloor };
  const legs = (w, d, h, s) => {
    for (const x of [-w / 2 + s, w / 2 - s]) for (const z of [-d / 2 + s, d / 2 - s]) aabox(b, [x - s, 0, z - s], [x + s, h, z + s], wood);
  };
  if (p.kind === 'bed') {
    const w = 2.0, d = 1.0;
    legs(w, d, 0.35, 0.05);
    aabox(b, [-w / 2, 0.22, -d / 2], [w / 2, 0.32, d / 2], wood); // frame
    aabox(b, [-w / 2 - 0.02, 0, -d / 2], [-w / 2 + 0.06, 0.8, d / 2], wood); // headboard
    aabox(b, [w / 2 - 0.06, 0, -d / 2], [w / 2 + 0.02, 0.5, d / 2], wood); // footboard
    const cloth = { layer: layerOf(p.clothTexture), tileMeters: 1, ao: () => 0.9 };
    aabox(b, [-w / 2 + 0.06, 0.32, -d / 2 + 0.04], [w / 2 - 0.06, 0.5, d / 2 - 0.04], { layer: layerOf(p.strawTexture), tileMeters: 1, ao: () => 0.85 }); // straw mattress
    aabox(b, [-w / 2 + 0.1, 0.5, -0.3], [-w / 2 + 0.5, 0.6, 0.3], cloth); // pillow
    aabox(b, [-w / 2 + 0.6, 0.5, -d / 2 + 0.02], [w / 2 - 0.08, 0.56, d / 2 - 0.02], { ...cloth, layer: layerOf(p.blanketTexture) }); // blanket
  } else if (p.kind === 'table') {
    const w = 1.6, d = 0.9, h = 0.78;
    legs(w - 0.1, d - 0.1, h - 0.06, 0.045);
    aabox(b, [-w / 2, h - 0.06, -d / 2], [w / 2, h, d / 2], { ...wood, uAlong: 0 });
    // stretchers: leg to leg along both long sides (legs at x, z = +-(size - 0.1) / 2 - 0.045)
    const lx = (w - 0.1) / 2 - 0.045;
    const lz = (d - 0.1) / 2 - 0.045;
    for (const z of [-lz, lz]) aabox(b, [-lx, 0.15, z - 0.025], [lx, 0.21, z + 0.025], wood);
  } else if (p.kind === 'chair') {
    const w = 0.45, h = 0.46;
    legs(w, w, h - 0.04, 0.025);
    aabox(b, [-w / 2, h - 0.04, -w / 2], [w / 2, h, w / 2], wood);
    for (const x of [-w / 2 + 0.025, w / 2 - 0.025]) aabox(b, [x - 0.025, h, -w / 2], [x + 0.025, 0.95, -w / 2 + 0.05], wood); // back posts
    for (const y of [0.7, 0.86]) aabox(b, [-w / 2, y, -w / 2], [w / 2, y + 0.07, -w / 2 + 0.04], wood); // back slats
  } else if (p.kind === 'bench') {
    const w = 1.6, d = 0.35, h = 0.45;
    aabox(b, [-w / 2, h - 0.05, -d / 2], [w / 2, h, d / 2], { ...wood, uAlong: 0 });
    for (const x of [-w / 2 + 0.15, w / 2 - 0.15]) aabox(b, [x - 0.04, 0, -d / 2 + 0.03], [x + 0.04, h - 0.05, d / 2 - 0.03], wood);
  } else if (p.kind === 'stove') {
    const w = 1.2, d = 0.9, h = 0.9;
    const stone = { layer: layerOf(p.stoneTexture), tileMeters: 0.8, ao: aoFloor };
    // body with a fire opening at the front: three blocks around a dark hollow
    aabox(b, [-w / 2, 0, -d / 2], [w / 2, h - 0.1, d / 2 - 0.3], stone); // back part
    aabox(b, [-w / 2, 0, d / 2 - 0.3], [-0.25, h - 0.1, d / 2], stone);
    aabox(b, [0.25, 0, d / 2 - 0.3], [w / 2, h - 0.1, d / 2], stone);
    aabox(b, [-0.25, 0.45, d / 2 - 0.3], [0.25, h - 0.1, d / 2], stone);
    aabox(b, [-0.25, 0, d / 2 - 0.3], [0.25, 0.08, d / 2], { ...stone, ao: () => 0.2 }); // hearth floor (dark)
    aabox(b, [-w / 2 - 0.04, h - 0.1, -d / 2 - 0.04], [w / 2 + 0.04, h, d / 2 + 0.04], stone); // top slab
    const ch = p.chimneyHeight;
    if (ch > h) aabox(b, [-0.22, h, -d / 2], [0.22, ch, -d / 2 + 0.44], stone); // chimney
  } else if (p.kind === 'chest') {
    // a plank box with a lid, standing on two runners, two dark bands over the lid and a lock plate at the front
    const w = 0.9, d = 0.5, h = 0.5;
    const dark = { layer: layerOf(p.metalTexture), tileMeters: 0.5, ao: aoFloor };
    for (const z of [-d / 2 + 0.06, d / 2 - 0.06]) aabox(b, [-w / 2, 0, z - 0.04], [w / 2, 0.05, z + 0.04], wood); // runners
    aabox(b, [-w / 2, 0.05, -d / 2], [w / 2, h - 0.08, d / 2], { ...wood, uAlong: 0 }); // body
    aabox(b, [-w / 2 - 0.02, h - 0.08, -d / 2 - 0.02], [w / 2 + 0.02, h, d / 2 + 0.02], { ...wood, uAlong: 0 }); // lid
    for (const x of [-w / 3, w / 3]) aabox(b, [x - 0.03, 0.05, -d / 2 - 0.025], [x + 0.03, h + 0.005, d / 2 + 0.025], dark); // bands
    aabox(b, [-0.06, h - 0.2, d / 2], [0.06, h - 0.05, d / 2 + 0.03], dark); // lock
  } else if (p.kind === 'cabinet') {
    // a tall cupboard: plank body, two closed doors with a gap between them, handles, a cornice on top, feet
    const w = 1.0, d = 0.5, h = 1.8;
    const dark = { layer: layerOf(p.metalTexture), tileMeters: 0.5, ao: aoFloor };
    for (const x of [-w / 2 + 0.05, w / 2 - 0.05]) for (const z of [-d / 2 + 0.05, d / 2 - 0.05]) aabox(b, [x - 0.04, 0, z - 0.04], [x + 0.04, 0.08, z + 0.04], wood); // feet
    aabox(b, [-w / 2, 0.08, -d / 2], [w / 2, h - 0.06, d / 2 - 0.03], wood); // body
    for (const s of [-1, 1]) {
      // a door: a panel standing out a little, 1 cm gap in the middle and to the frame
      aabox(b, [s < 0 ? -w / 2 + 0.04 : 0.01, 0.14, d / 2 - 0.03], [s < 0 ? -0.01 : w / 2 - 0.04, h - 0.12, d / 2], wood);
      aabox(b, [s * 0.05 - 0.015, h * 0.5 - 0.08, d / 2], [s * 0.05 + 0.015, h * 0.5 + 0.08, d / 2 + 0.03], dark); // handle
    }
    aabox(b, [-w / 2 - 0.04, h - 0.06, -d / 2 - 0.02], [w / 2 + 0.04, h, d / 2 + 0.03], wood); // cornice
  }
  b.colliderHint = hullAround(b);
  return b;
}

/**
 * @param {any} p  resolved prop parameters
 * @param {(id: string) => number} layerOf
 */
export function buildProp(p, layerOf) {
  const b = new MeshBuilder();
  const rng = createRng(p.seed * 53 + 11);
  const R = (a, c) => a + (c - a) * rng();
  if (p.kind === 'bale') {
    const straw = { layer: layerOf(p.strawTexture), tileMeters: 0.6, ao: aoFloor };
    const w = 1.0 * R(0.9, 1.1), d = 0.5, h = 0.42;
    aabox(b, [-w / 2, 0, -d / 2], [w / 2, h, d / 2], { ...straw, uAlong: 0 });
    // two bands of twine around it
    const band = { layer: layerOf(p.clothTexture), tileMeters: 0.5, ao: aoFloor };
    for (const x of [-w / 4, w / 4]) aabox(b, [x - 0.02, -0.005, -d / 2 - 0.006], [x + 0.02, h + 0.006, d / 2 + 0.006], band);
    b.colliderHint = hullAround(b);
  } else if (p.kind === 'sack') {
    // a round-bellied sack, tied at the neck; leaning a little
    const lean = [R(-0.05, 0.05), 0, R(-0.05, 0.05)];
    const hs = [0, 0.04, 0.16, 0.34, 0.5, 0.6, 0.66, 0.72];
    const rs = [0.01, 0.22, 0.27, 0.27, 0.21, 0.07, 0.09, 0.005].map((r) => r * R(0.95, 1.05));
    const path = hs.map((y) => [lean[0] * y * 2, y, lean[2] * y * 2]);
    tube(b, path, rs, 10, { layer: layerOf(p.clothTexture), tileMeters: 0.6, aroundRepeat: 2, wind: () => 0, ao: aoFloor });
    b.colliderHint = hullAround(b);
  } else if (p.kind === 'scarecrow') {
    const pole = { layer: layerOf(p.woodTexture), tileMeters: 1, aroundRepeat: 1, wind: () => 0, ao: () => 1 };
    tube(b, [[0, -0.4, 0], [0, 2.0, 0]], [0.05, 0.04], 6, pole);
    tube(b, [[-0.78, 1.5, 0], [-0.75, 1.5, 0], [0.75, 1.5, 0], [0.78, 1.5, 0]], [0.002, 0.035, 0.035, 0.002], 5, pole);
    const cloth = { layer: layerOf(p.clothTexture), tileMeters: 0.8, ao: () => 0.9 };
    // shirt: body + sleeves along the crossbar, swaying a little in the wind
    box(b, [0, 1.25, 0], [[0.22, 0, 0], [0, 0.3, 0], [0, 0, 0.13]], { ...cloth, wind: 0.3 });
    box(b, [0, 1.48, 0], [[0.6, 0, 0], [0, 0.08, 0], [0, 0, 0.08]], { ...cloth, wind: 0.4 });
    // head: a stuffed sack; hat: a straw cone with a brim
    tube(b, [[0, 1.6, 0], [0, 1.68, 0], [0, 1.8, 0], [0, 1.9, 0]], [0.06, 0.15, 0.15, 0.02], 8, { layer: layerOf(p.headTexture), tileMeters: 0.5, aroundRepeat: 1, wind: () => 0.1, ao: () => 1 });
    const straw = { layer: layerOf(p.strawTexture), tileMeters: 0.5, aroundRepeat: 2, wind: () => 0.15, ao: () => 1 };
    tube(b, [[0, 1.84, 0], [0, 1.86, 0], [0, 2.05, 0]], [0.34, 0.17, 0.005], 10, straw);
    b.colliderHint = [{ type: 'capsule', a: [0, 0, 0], b: [0, 1.9, 0], r: 0.25 }];
  }
  return b;
}

/**
 * One fence section along +x.
 * @param {any} p  resolved fence parameters
 * @param {(id: string) => number} layerOf
 */
export function buildFence(p, layerOf) {
  const b = new MeshBuilder();
  const rng = createRng(p.seed * 17 + 3);
  const L = p.length;
  const wood = { layer: layerOf(p.woodTexture), tileMeters: 1, aroundRepeat: 1, wind: () => 0, ao: aoFloor };
  b.colliderHint = [];
  for (const x of [0, L]) {
    const top = p.height * (1 + 0.05 * (rng() - 0.5));
    tube(b, [[x, -0.5, 0], [x, top - 0.04, 0], [x, top, 0]], [p.postRadius, p.postRadius * 0.95, 0.002], 6, wood); // rounded-off top
    b.colliderHint.push({ type: 'capsule', a: [x, 0, 0], b: [x, top, 0], r: p.postRadius });
  }
  const rails = Math.max(1, Math.round(p.rails));
  for (let i = 0; i < rails; i++) {
    const y = p.height * (0.4 + (0.5 * i) / Math.max(1, rails - 1)) - (rails === 1 ? 0 : 0.05);
    const sag = 0.03 * rng();
    const r = p.postRadius * 0.7;
    // on the posts' center line (z = 0), ends inside the posts
    tube(b, [[0, y, 0], [L / 2, y - sag, 0], [L, y, 0]], [r, r, r], 5, wood);
    b.colliderHint.push({ type: 'capsule', a: [0, y, 0], b: [L, y, 0], r });
  }
  return b;
}
