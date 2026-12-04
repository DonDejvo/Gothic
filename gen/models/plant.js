// Small plants made only of cards: bushes (cards over a dome, facing out), ferns (fronds radiating
// from the center, tilted outward), clumps (reeds, grass tufts, flowers: upright cards in a star).

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, card, vec } from './meshBuilder.js';

const { add, sub, scale, norm, cross } = vec;

/**
 * @param {any} p  resolved plant parameters
 * @param {(id: string) => number} layerOf
 */
export function buildPlant(p, layerOf) {
  const rng = createRng(p.seed * 977 + 3);
  const R = (a = 0, b = 1) => a + (b - a) * rng();
  const b = new MeshBuilder();
  const layer = layerOf(p.cardTexture);
  // below Detail 1 (gen/models/detail.js): fewer, bigger cards with the same coverage; above 1 nothing changes
  const thin = Math.min(1, p.detail);
  const count = Math.max(2, Math.round(p.count * thin));
  const sizeK = 1 / Math.sqrt(Math.max(thin, count / Math.max(2, p.count)));
  const center = [0, p.height * 0.5, 0];
  const radius = Math.max(p.radius, p.height * 0.5, 0.2);
  const m = {
    layer,
    ao: (q) => 0.5 + 0.5 * Math.min(1, Math.hypot(...sub(q, center)) / radius),
    wind: (q, tip) => Math.min(1, (q[1] / Math.max(p.height, 0.3)) * 0.8 + (tip ? 0.2 : 0)),
    normalFor: (q, face) => norm(add(scale(face, 0.4), scale(norm(sub(q, [0, 0, 0])), 0.6))),
  };
  for (let i = 0; i < count; i++) {
    const az = (i / count) * Math.PI * 2 + R(-0.3, 0.3);
    const out = [Math.cos(az), 0, Math.sin(az)];
    const size = p.cardSize * R(0.8, 1.2) * sizeK;
    if (p.style === 'bush') {
      // cards spread over a dome, each pointing away from the middle
      const el = R(0.15, 1.2);
      const dir = norm(add(scale(out, Math.cos(el)), [0, Math.sin(el) + 0.2, 0]));
      const base = add([0, p.height * 0.25 * R(0.5, 1.2), 0], scale(dir, p.radius * R(0.1, 0.6)));
      const up = norm(add(dir, [0, 0.4, 0]));
      const facing = norm(cross(up, cross(out, up)));
      card(b, base, up, rotateFacing(facing, up, R(-0.8, 0.8)), size, size, m);
    } else if (p.style === 'fern') {
      // fronds from the center, leaning out by `tilt`
      const tilt = (p.tilt + R(-10, 10)) * (Math.PI / 180);
      const up = norm(add(scale(out, Math.sin(tilt)), [0, Math.cos(tilt), 0]));
      const facing = norm(cross(cross(up, [0, 1, 0]), up));
      card(b, add([0, -0.05, 0], scale(out, p.radius * 0.1)), up, facing[1] < 0 ? scale(facing, -1) : facing, size * 0.6, size, m);
    } else {
      // clump: upright cards crossing in the middle (a star seen from above)
      const tilt = R(0, p.tilt) * (Math.PI / 180);
      const up = norm(add(scale(out, Math.sin(tilt)), [0, Math.cos(tilt), 0]));
      const facing = norm(cross(up, [-Math.sin(az), 0, Math.cos(az)]));
      card(b, add([0, -0.05, 0], scale(out, R(0, p.radius))), up, facing, size, size * p.aspect, m);
    }
  }
  return b;
}

function rotateFacing(f, axis, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return norm(add(scale(f, c), scale(cross(axis, f), s)));
}
