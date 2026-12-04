// Roots hanging from a cave ceiling: a bundle of thin, wobbling strands growing down from the model origin
// (= the point on the ceiling), some forking. The tops reach a little up into the rock, so where they enter
// the ceiling is never visible. Meant for cave ceilings (cave scatter rules; caves are not built for now).

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, vec } from './meshBuilder.js';
import { detailTube, tolerance } from './detail.js';

const { add, scale } = vec;

/**
 * @param {any} p  resolved roots parameters
 * @param {(id: string) => number} layerOf
 */
export function buildRoots(p, layerOf) {
  const rng = createRng(p.seed * 389 + 11);
  const R = (a = 0, b = 1) => a + (b - a) * rng();
  const b = new MeshBuilder();
  const layer = layerOf(p.barkTexture);
  const tol = tolerance(p.length, p.detail); // triangles: detail.js
  const m = (len) => ({ layer, tileMeters: p.barkTile, aroundRepeat: 1, wind: () => 0, ao: (q) => 0.45 + 0.55 * Math.min(1, -q[1] / Math.max(len, 0.1)) });

  const strand = (start, length, radius, depth) => {
    const steps = Math.max(4, Math.round(length / 0.2));
    const path = [];
    const radii = [];
    let pos = start;
    let dir = [R(-0.3, 0.3), -1, R(-0.3, 0.3)];
    for (let i = 0; i <= steps; i++) {
      path.push(pos);
      const t = i / steps;
      radii.push(radius * (1 - t * 0.85) * (i === steps ? 0 : 1)); // pointed tip: no open end
      // wobble, mostly downward
      dir = [dir[0] + R(-p.wobble, p.wobble), -1, dir[2] + R(-p.wobble, p.wobble)];
      const l = Math.hypot(...dir);
      pos = add(pos, scale(dir, length / steps / l));
    }
    detailTube(b, path, radii, tol, m(length));
    // a fork from the upper part
    if (depth === 0 && rng() < p.forks) {
      const i = Math.floor(R(0.25, 0.6) * steps);
      strand(path[i], length * R(0.35, 0.6), radii[i] * 0.6, 1);
    }
  };

  const count = Math.max(1, Math.round(p.count));
  for (let i = 0; i < count; i++) {
    const a = R(0, Math.PI * 2);
    const r = Math.sqrt(R(0, 1)) * p.spread;
    const start = [Math.cos(a) * r, 0.25, Math.sin(a) * r]; // starts inside the ceiling
    strand(start, p.length * R(0.45, 1), p.thickness * R(0.6, 1.2), 0);
  }
  return b;
}
