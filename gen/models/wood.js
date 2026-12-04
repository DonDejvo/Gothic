// Dead wood on the ground: stumps (short vertical trunk, flared, roots, cut top) and fallen logs
// (horizontal trunk with cut ends and a few broken branch stubs).

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, tube, vec } from './meshBuilder.js';
import { detailTube, ringSides, simplifyPath, tolerance } from './detail.js';

const { add, scale, norm, cross } = vec;

/** A flat disc closing a tube end, textured with the cut-wood (rings) image. */
function cap(b, center, normal, radius, sides, layer, ao) {
  const t = norm(cross(normal, Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const s = cross(normal, t);
  const c = b.vertex(center, normal, [0.5, 0.5], { layer, ao });
  const ring = b.vertexCount;
  for (let k = 0; k <= sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    const dir = add(scale(t, Math.cos(a)), scale(s, Math.sin(a)));
    b.vertex(add(center, scale(dir, radius)), normal, [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)], { layer, ao });
  }
  for (let k = 0; k < sides; k++) b.triangle(c, ring + k, ring + k + 1);
}

/**
 * @param {any} p  resolved wood parameters
 * @param {(id: string) => number} layerOf
 */
export function buildWood(p, layerOf) {
  const rng = createRng(p.seed * 131 + 7);
  const R = (a = 0, b = 1) => a + (b - a) * rng();
  const b = new MeshBuilder();
  const bark = layerOf(p.barkTexture);
  const cut = layerOf(p.cutTexture);
  // triangles (detail.js): the main tube's sides (also its cut-end discs) from the radius
  const tol = tolerance(Math.max(p.length, p.radius * 2), p.detail);
  const sides = ringSides(p.radius, tol, 5);
  const main = (path, radii) => {
    const s = simplifyPath(path, radii, tol);
    tube(b, s.path, s.radii, sides, opts(p.radius));
  };
  const opts = (r0) => ({ layer: bark, tileMeters: p.barkTile, aroundRepeat: Math.max(1, Math.round((2 * Math.PI * r0) / p.barkTile)), wind: () => 0, ao: (q) => Math.min(1, 0.6 + 0.4 * (q[1] / Math.max(p.radius * 2, 0.5))) });

  if (p.kind === 'stump') {
    const h = p.length;
    const path = [];
    const radii = [];
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      path.push([R(-0.02, 0.02), -0.3 + t * (h + 0.3), R(-0.02, 0.02)]);
      radii.push(p.radius * (1 + p.flare * Math.exp(-t * 6)));
    }
    main(path, radii);
    cap(b, path[4], [0, 1, 0], radii[4], sides, cut, 1);
    b.colliderHint = [{ type: 'capsule', a: [0, Math.min(p.radius, h / 2), 0], b: [0, Math.max(h - p.radius * 0.7, Math.min(p.radius, h / 2)), 0], r: p.radius * 1.05 }];
    // roots: short curved tubes going out and down
    const roots = p.roots;
    for (let k = 0; k < roots; k++) {
      const az = (k / roots) * Math.PI * 2 + R(-0.3, 0.3);
      const out = [Math.cos(az), 0, Math.sin(az)];
      const len = p.radius * R(1.5, 2.5);
      const rp = [add([0, 0.15, 0], scale(out, p.radius * 0.6)), add([0, 0.05, 0], scale(out, p.radius + len * 0.45)), add([0, -0.15, 0], scale(out, p.radius + len))];
      detailTube(b, rp, [p.radius * 0.35, p.radius * 0.2, 0.002], tol, opts(p.radius * 0.35));
    }
  } else {
    // log lying along x, resting on the ground
    const L = p.length;
    const bend = R(-1, 1) * p.bend;
    const path = [];
    const radii = [];
    const segs = 6;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      path.push([-L / 2 + t * L, p.radius * 0.85 + Math.sin(t * Math.PI) * bend * 0.3, Math.sin(t * Math.PI) * bend]);
      radii.push(p.radius * (1 - 0.25 * t));
    }
    main(path, radii);
    b.colliderHint = [];
    for (let i = 0; i < segs; i += 2) b.colliderHint.push({ type: 'capsule', a: path[i], b: path[i + 2], r: radii[i + 1] });
    cap(b, path[0], norm(vec.sub(path[0], path[1])), radii[0], sides, cut, 0.9);
    cap(b, path[segs], norm(vec.sub(path[segs], path[segs - 1])), radii[segs], sides, cut, 0.9);
    // broken branch stubs sticking out
    for (let k = 0; k < p.stubs; k++) {
      const t = R(0.2, 0.9);
      const i = Math.min(segs - 1, Math.floor(t * segs));
      const at = path[i];
      const dir = norm([R(-0.4, 0.4), R(0.2, 1), R(-1, 1)]);
      const len = p.radius * R(1.5, 4);
      detailTube(b, [at, add(at, scale(dir, len * 0.5)), add(at, scale(dir, len))], [p.radius * 0.3, p.radius * 0.2, 0.002], tol, opts(p.radius * 0.3));
    }
  }
  return b;
}
