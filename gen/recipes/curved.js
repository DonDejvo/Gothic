// The world as the generators see it: every area outline and every line replaced by its smooth curve
// (engine/math/curve.js), as a dense polyline. The recipe keeps only the control points (+ sharp flags);
// terrain, scatter and water all start from this, so they agree on the exact shape.

import { curveOutline } from '../../engine/math/curve.js';

/** @param {any} world  world.json */
export function curvedWorld(world) {
  return {
    ...world,
    areas: (world.areas ?? []).map((a) => ({ ...a, polygon: curveOutline(a.polygon, true) })),
    lines: (world.lines ?? []).map((l) => ({ ...l, points: curveOutline(l.points, false) })),
  };
}
