// Parametric trees: trunk -> branches (level 1) -> twigs (level 2) -> foliage cards (alpha cut-outs).
// Every number is a parameter (gen/models/schemas.js "tree"); the seed varies each variant.
// Pure JS (browser + Node).
//
// One full-detail mesh; far away the game shows the baked impostor instead (gen/models/impostor.js).
// Triangles (gen/models/detail.js): tube sides and path points from the tolerance (3 cm at Detail 1); twigs thinner
// than 0.4 x the tolerance are left out (their cards stay); below Detail 1 fewer, bigger cards (same coverage).
//
// Looks (presets in the project's recipes/models.json):
//   pine:   tall straight trunk, branches only in the top part, angled up, needle tufts at the tips
//   spruce: branches from near the ground, long at the bottom, short at the top, drooping, dense needles
//   broadleaf: shorter thicker trunk, wide crown of forked branches, leaf clusters along the twigs
//   dead:   bare grey trunk, few short broken branches, no foliage

import { createRng } from '../../engine/math/rng.js';
import { MeshBuilder, card, vec } from './meshBuilder.js';
import { detailTube, tolerance } from './detail.js';

const { add, sub, scale, norm, cross, dot } = vec;
const deg = Math.PI / 180;

/**
 * @param {any} p  resolved tree parameters
 * @param {(id: string) => number} layerOf  texture id -> layer in models/textures.json
 * @returns {MeshBuilder}
 */
export function buildTree(p, layerOf) {
  const rng = createRng(p.seed * 7919 + 17);
  const R = (a = 0, b = 1) => a + (b - a) * rng();
  const b = new MeshBuilder();
  const bark = layerOf(p.barkTexture);
  const foliage = p.cardTexture ? layerOf(p.cardTexture) : -1;
  const tol = tolerance(p.height, p.detail);

  // ---- trunk path: lean (curving toward the top) + gnarl (slow wobble)
  const segs = 14;
  const leanDir = R(0, Math.PI * 2);
  const phases = [R(0, 6.3), R(0, 6.3), R(0, 6.3), R(0, 6.3)];
  const trunkAt = (t) => {
    const lean = p.lean * t * t;
    const g = p.gnarl * Math.sin(t * 9 + phases[0]) * 0.6 + p.gnarl * Math.sin(t * 21 + phases[1]) * 0.25;
    const g2 = p.gnarl * Math.sin(t * 11 + phases[2]) * 0.6 + p.gnarl * Math.sin(t * 17 + phases[3]) * 0.25;
    return [Math.cos(leanDir) * lean + g * t, t * p.height, Math.sin(leanDir) * lean + g2 * t];
  };
  const trunkRadius = (t) => p.trunkRadius * (1 - t * (1 - p.trunkTaper)) * (1 + p.flare * Math.exp(-t * 25));
  const path = [];
  const radii = [];
  // a little below 0 so the trunk sits in the ground on slopes
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    path.push(i === 0 ? add(trunkAt(0), [0, -0.4, 0]) : trunkAt(t));
    radii.push(i === segs ? 0.002 : trunkRadius(t)); // the top closes to a point: no open end
  }

  // crown: where foliage is (for card normals and AO); filled while placing cards, used after
  const cards = [];
  const limbs = []; // { path, radii, wind0, wind1, level }

  // ---- branches (level 1)
  const n = Math.round(p.branchCount);
  const whorl = Math.max(1, Math.round(p.whorl));
  for (let i = 0; i < n; i++) {
    const w = Math.floor(i / whorl); // whorl number
    const whorls = Math.ceil(n / whorl);
    const k = whorls > 1 ? w / (whorls - 1) : 0.5; // 0 = lowest, 1 = highest
    const t = p.branchStart + (p.branchEnd - p.branchStart) * k + R(-0.5, 0.5) * (p.branchEnd - p.branchStart) / whorls * (whorl > 1 ? 0.3 : 1);
    const az = whorl > 1 ? ((i % whorl) / whorl) * Math.PI * 2 + w * 0.9 + R(-0.3, 0.3) : i * 2.39996 + R(-0.4, 0.4);
    const out = [Math.cos(az), 0, Math.sin(az)];
    const angle = (p.branchAngle + (p.branchAngleTop - p.branchAngle) * k + R(-1, 1) * p.angleJitter) * deg;
    let dir = norm(add(scale(out, Math.sin(angle)), [0, Math.cos(angle), 0]));
    const len = (p.branchLength + (p.branchLengthTop - p.branchLength) * Math.pow(k, p.lengthCurve)) * R(0.8, 1.2);
    const broken = rng() < p.broken;
    const L = broken ? len * R(0.15, 0.4) : len;
    const base = trunkAt(Math.min(t, 0.98));
    const r0 = Math.max(0.02, trunkRadius(t) * p.branchRadius);
    const steps = 6;
    const bp = [sub(base, scale(out, trunkRadius(t) * 0.3))];
    const br = [r0];
    let cur = bp[0];
    for (let s = 1; s <= steps; s++) {
      // droop pulls the direction down along the branch, upCurve lifts the tip back up (spruce tips)
      dir = norm(add(dir, [R(-1, 1) * p.branchWobble, -p.droop / steps + p.upCurve * (s / steps) * 0.4 / steps, R(-1, 1) * p.branchWobble]));
      cur = add(cur, scale(dir, L / steps));
      bp.push(cur);
      br.push(s === steps ? 0.002 : r0 * (1 - 0.85 * (s / steps)));
    }
    limbs.push({ path: bp, radii: br, level: 1, broken, t });
  }

  // ---- twigs (level 2) on each unbroken branch
  const level2 = [];
  for (const limb of limbs) {
    if (limb.broken || p.twigCount <= 0) continue;
    const m = Math.round(p.twigCount);
    const L = pathLength(limb.path);
    for (let j = 0; j < m; j++) {
      const s = p.twigStart + (1 - p.twigStart) * (j + R(0.2, 0.8)) / m;
      const { point, tangent } = along(limb.path, s);
      const side = j % 2 === 0 ? 1 : -1;
      const horiz = norm(cross(tangent, [0, 1, 0]));
      let d = norm(add(add(scale(tangent, Math.cos(p.twigAngle * deg)), scale(horiz, side * Math.sin(p.twigAngle * deg))), [0, R(-0.2, 0.3), 0]));
      const len = L * p.twigLength * (1 - 0.5 * s) * R(0.7, 1.2);
      const tp = [point];
      const steps = 3;
      let c = point;
      for (let q = 1; q <= steps; q++) {
        d = norm(add(d, [0, -p.droop * 0.5 / steps, 0]));
        c = add(c, scale(d, len / steps));
        tp.push(c);
      }
      const r = Math.max(0.012, lerpRadius(limb, s) * 0.45);
      level2.push({ path: tp, radii: [r, r * 0.6, r * 0.35, 0.002], level: 2 });
    }
  }

  // ---- foliage cards along the outer limbs (twigs, or branches without twigs)
  if (foliage >= 0) {
    const bearers = p.twigCount > 0 ? [...level2, ...limbs.filter((l) => !l.broken && p.foliageOnBranches)] : limbs.filter((l) => !l.broken);
    // coarser than Detail 1: fewer cards, each bigger, so the crown keeps its coverage (count x size^2)
    const thin = Math.min(1, p.detail);
    const density = p.cardDensity * thin;
    const sizeK = 1 / Math.sqrt(thin);
    for (const limb of bearers) {
      const L = pathLength(limb.path);
      const count = Math.max(1, Math.round(L * density));
      for (let c = 0; c < count; c++) {
        const s = p.foliageStart + (1 - p.foliageStart) * (count === 1 ? 1 : c / (count - 1));
        const { point, tangent } = along(limb.path, Math.min(s, 1));
        // the card points out along the limb, tilted up a little; turned randomly around that axis
        const up = norm(add(tangent, [R(-0.3, 0.3), p.cardLift + R(-0.2, 0.2), R(-0.3, 0.3)]));
        const facing = norm(rotateAround(perpendicular(up), up, R(0, Math.PI * 2)));
        const size = p.cardSize * R(0.8, 1.2) * sizeK;
        cards.push({ base: sub(point, scale(up, size * 0.15)), up, facing, size });
      }
    }
    // a few cards around the very top (conifer tips)
    const top = trunkAt(1);
    const topCards = Math.max(p.topCards > 0 ? 1 : 0, Math.round(p.topCards * thin));
    for (let c = 0; c < topCards; c++) {
      const up = norm([R(-0.35, 0.35), 1, R(-0.35, 0.35)]);
      const facing = norm(rotateAround(perpendicular(up), up, (c / topCards) * Math.PI + R(0, 0.5)));
      const size = p.cardSize * R(0.8, 1.1) * sizeK;
      cards.push({ base: sub(top, scale(up, size * 0.55)), up, facing, size });
    }
  }

  // crown volume (cards' bottom-middle points): center + radius, for bent normals and AO
  let center = [0, p.height * 0.7, 0];
  let radius = Math.max(p.height * 0.25, 1);
  if (cards.length) {
    center = scale(cards.reduce((s, c) => add(s, add(c.base, scale(c.up, c.size * 0.5))), [0, 0, 0]), 1 / cards.length);
    radius = Math.max(0.5, ...cards.map((c) => Math.hypot(...sub(add(c.base, scale(c.up, c.size)), center))));
  }
  const inCrown = (q) => Math.min(1, Math.hypot(...sub(q, center)) / radius);
  const aoAt = (q) => (cards.length ? 0.55 + 0.45 * Math.pow(inCrown(q), 0.7) : 1);
  const windAt = (q) => Math.min(1, Math.pow(Math.max(0, q[1]) / p.height, 2) * 0.35 + Math.hypot(q[0], q[2]) / Math.max(radius, 1) * 0.6);

  // ---- meshes
  const barkOpts = (r0) => ({
    layer: bark,
    tileMeters: p.barkTile,
    aroundRepeat: Math.max(1, Math.round((2 * Math.PI * r0) / p.barkTile)),
    ao: (q) => (cards.length ? 0.7 + 0.3 * inCrown(q) : 1),
  });
  detailTube(b, path, radii, tol, { ...barkOpts(p.trunkRadius), wind: (t) => 0.3 * t * t }, 4);
  // collider hint (gen/models/collider.js): the trunk as a chain of capsules, up to the lowest branches
  const top = Math.max(0.25, Math.min(0.9, p.branchStart + 0.1));
  const k = Math.max(2, Math.round(top * segs));
  b.colliderHint = [];
  for (let i = 0; i < k; i += 2) {
    const j = Math.min(k, i + 2);
    b.colliderHint.push({ type: 'capsule', a: path[i], b: path[j], r: Math.max(0.08, radii[Math.min(j, segs - 1)] * 0.9) });
  }
  for (const limb of limbs) {
    detailTube(b, limb.path, limb.radii, tol, { ...barkOpts(limb.radii[0]), wind: (t) => windAt(limb.path[0]) + t * 0.3 });
  }
  for (const twig of level2) {
    if (twig.radii[0] < tol * 0.4) continue; // thinner than a few pixels where this detail is seen: cards only
    detailTube(b, twig.path, twig.radii, tol, { ...barkOpts(twig.radii[0]), wind: () => windAt(twig.path[0]) + 0.2 });
  }
  for (const c of cards) {
    card(b, c.base, c.up, c.facing, c.size, c.size, {
      layer: foliage,
      ao: aoAt,
      wind: (q, tip) => Math.min(1, windAt(q) + (tip ? 0.25 : 0.1)),
      // half the card's own facing, half "out of the crown": the crown shades like one soft ball
      // + a lift upward: the underside of the crown still catches sky light instead of turning black
      normalFor: (q, face) => norm(add(add(scale(face, 0.3), scale(norm(sub(q, center)), 0.6)), [0, 0.45, 0])),
    });
  }
  return b;
}

// ---------------------------------------------------------------- helpers

function pathLength(path) {
  let L = 0;
  for (let i = 1; i < path.length; i++) L += Math.hypot(...sub(path[i], path[i - 1]));
  return L;
}

/** point + direction at fraction s (0..1 of the length) along a path */
function along(path, s) {
  const total = pathLength(path);
  let want = s * total;
  for (let i = 1; i < path.length; i++) {
    const seg = Math.hypot(...sub(path[i], path[i - 1]));
    if (want <= seg || i === path.length - 1) {
      const f = seg > 0 ? Math.min(1, want / seg) : 0;
      const d = norm(sub(path[i], path[i - 1]));
      return { point: add(path[i - 1], scale(sub(path[i], path[i - 1]), f)), tangent: d };
    }
    want -= seg;
  }
  return { point: path[path.length - 1], tangent: [0, 1, 0] };
}

function lerpRadius(limb, s) {
  const f = s * (limb.radii.length - 1);
  const i = Math.min(Math.floor(f), limb.radii.length - 2);
  return limb.radii[i] + (limb.radii[i + 1] - limb.radii[i]) * (f - i);
}

function perpendicular(v) {
  return norm(cross(v, Math.abs(v[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}

/** Rodrigues rotation of v around unit axis k by angle a */
function rotateAround(v, k, a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}
