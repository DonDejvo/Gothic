// Mushrooms: a stem (tube) with a cap (a dome, curled under at the rim, with a darker underside), alone or in a
// cluster (the first one in the middle is the biggest, the others smaller around it).
// Cap texture (texture lab "cap"): u = around the cap, v = from the top center (0) to the rim (1).

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, vec } from './meshBuilder.js';
import { detailTube, ringSides, tolerance } from './detail.js';

const { add, sub, scale, norm, cross, dot } = vec;


/**
 * @param {any} p  resolved mushroom parameters
 * @param {(id: string) => number} layerOf
 */
export function buildMushroom(p, layerOf) {
  const rng = createRng(p.seed * 613 + 7);
  const R = (a = 0, b = 1) => a + (b - a) * rng();
  const b = new MeshBuilder();
  const capLayer = layerOf(p.capTexture);
  const stemLayer = layerOf(p.stemTexture);
  const count = Math.max(1, Math.round(p.count));
  b.colliderHint = []; // big mushrooms only (below)
  for (let i = 0; i < count; i++) {
    const s = i === 0 ? 1 : R(1 - p.sizeVariation, 1 - p.sizeVariation * 0.3);
    const az = R(0, Math.PI * 2);
    const base = i === 0 ? [0, 0, 0] : [Math.cos(az) * p.spread * R(0.35, 1), 0, Math.sin(az) * p.spread * R(0.35, 1)];
    // lean: away from the middle of the cluster (the first one: any direction)
    const leanAz = i === 0 ? R(0, Math.PI * 2) : az + R(-0.5, 0.5);
    const lean = (R(0.3, 1) * p.tilt * Math.PI) / 180;
    const axis = norm([Math.sin(lean) * Math.cos(leanAz), Math.cos(lean), Math.sin(lean) * Math.sin(leanAz)]);
    const stemH = p.stemHeight * s;
    const stemR = p.stemRadius * s;
    // stem: from a bit below the ground to under the cap, slightly bent, thicker at the foot
    const path = [];
    const radii = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const bend = Math.sin(t * Math.PI) * stemH * 0.06;
      path.push(add(add(base, scale(axis, -0.03 * s + t * stemH)), [bend, 0, 0]));
      radii.push(stemR * (1.25 - 0.25 * t));
    }
    // the stem goes on up INTO the cap (a closed tip hidden inside the dome): no gap between stem and cap
    const top = path[path.length - 1];
    path.push(add(top, scale(axis, p.capHeight * s * 0.6)));
    radii.push(stemR * 0.6);
    // triangles (detail.js): the cap's points around from its radius, rings from top to rim = a third of that
    const tol = tolerance(2 * p.capRadius * s, p.detail);
    const segments = ringSides(p.capRadius * s, tol, 5, 24);
    const rings = Math.max(2, Math.ceil(segments / 3));
    detailTube(b, path, radii, tol, { layer: stemLayer, tileMeters: Math.max(stemH, 0.05), aroundRepeat: 1, wind: () => 0, ao: (q) => 0.55 + 0.45 * Math.min(1, (q[1] - base[1]) / Math.max(stemH, 1e-3)) });
    const capStart = b.vertexCount;
    cap(b, top, axis, p.capRadius * s, p.capHeight * s, stemR, capLayer, stemLayer, p.capTile, rings, segments);
    if (p.capRadius * s >= 0.3) {
      b.colliderHint.push({ type: 'capsule', a: path[0], b: top, r: stemR * 1.1 });
      const pts = [];
      for (let v = capStart; v < b.vertexCount; v++) pts.push([b.positions[v * 3], b.positions[v * 3 + 1], b.positions[v * 3 + 2]]);
      b.colliderHint.push({ type: 'hullOf', points: pts });
    }
  }
  return b;
}

/** Dome + curled rim + underside around the stem top. */
function cap(b, top, axis, radius, height, stemR, capLayer, stemLayer, tile, RINGS, SEGMENTS) {
  // a frame around the axis
  const side = norm(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const side2 = cross(axis, side);
  const ring = (k) => {
    const a = (k / SEGMENTS) * Math.PI * 2;
    return add(scale(side, Math.cos(a)), scale(side2, Math.sin(a)));
  };
  // the dome sits a little above the stem top; the rim curls down below the dome's base
  const center = add(top, scale(axis, height * 0.15));
  const start = b.vertexCount;
  for (let j = 0; j <= RINGS; j++) {
    const phi = (j / RINGS) * (Math.PI / 2) * 1.12; // a bit past the equator: the rim curls under
    for (let k = 0; k <= SEGMENTS; k++) {
      const dir = ring(k);
      const p = add(add(center, scale(axis, height * Math.cos(phi))), scale(dir, radius * Math.min(1, Math.sin(phi) + 0.02)));
      const n = norm(add(scale(dir, Math.sin(phi) / radius), scale(axis, Math.cos(phi) / height)));
      b.vertex(p, n, [(k / SEGMENTS) * tile, j / RINGS], { layer: capLayer, ao: 0.75 + 0.25 * (1 - j / RINGS) });
    }
  }
  for (let j = 0; j < RINGS; j++) {
    for (let k = 0; k < SEGMENTS; k++) {
      const a0 = start + j * (SEGMENTS + 1) + k;
      const b0 = a0 + SEGMENTS + 1;
      outward(b, a0, a0 + 1, b0, center);
      outward(b, b0, a0 + 1, b0 + 1, center);
    }
  }
  // underside (gills): from the rim in to the stem, facing down, dark
  const rimRing = start + RINGS * (SEGMENTS + 1);
  const under = b.vertexCount;
  const down = scale(axis, -1);
  for (let k = 0; k <= SEGMENTS; k++) {
    const dir = ring(k);
    const rimP = [b.positions[(rimRing + k) * 3], b.positions[(rimRing + k) * 3 + 1], b.positions[(rimRing + k) * 3 + 2]];
    b.vertex(rimP, down, [(k / SEGMENTS) * tile, 0.95], { layer: stemLayer, ao: 0.45 });
    // inner edge INSIDE the stem (0.8 x its radius) and a bit below the stem top: the stem pierces the underside
    b.vertex(add(add(top, scale(axis, -height * 0.05)), scale(dir, stemR * 0.8)), down, [(k / SEGMENTS) * tile, 0.2], { layer: stemLayer, ao: 0.3 });
  }
  const above = add(center, scale(axis, height * 2)); // the underside faces DOWN: away from a point above the cap
  for (let k = 0; k < SEGMENTS; k++) {
    const r0 = under + k * 2;
    outward(b, r0, r0 + 2, r0 + 1, above);
    outward(b, r0 + 1, r0 + 2, r0 + 3, above);
  }
}

/** A triangle facing away from `from` (flipped if needed), so winding is always right. */
function outward(b, i, j, k, from) {
  const P = (v) => [b.positions[v * 3], b.positions[v * 3 + 1], b.positions[v * 3 + 2]];
  const [a, c, d] = [P(i), P(j), P(k)];
  const n = cross(sub(c, a), sub(d, a));
  if (dot(n, sub(a, from)) >= 0) b.triangle(i, j, k);
  else b.triangle(i, k, j);
}
