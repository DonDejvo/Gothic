#include "common/frame.wgsl"

// Ground foliage (grass, ferns, flowers) in view of the camera, placed EVERY FRAME, nothing stored
// (engine/render/foliagePass.js). One thread per 1 m world cell of the rectangle that covers the part of the
// ground the view can see within the foliage radius (the CPU computes it); cells that cannot be in view stop
// right away, so nothing is spent behind the camera.
//
// The grid is fixed to the WORLD (cell = floor(world position)), only which cells are looked at moves with the
// camera. Everything about a candidate comes from a hash of its cell + slot number, so a tuft is always at the
// same spot with the same size and turn: walking around never makes grass slide or change.
//
// Per cell up to 8 candidate slots. Candidate s exists if s + random < density of its rule, so a density of
// 2.5 per m² gives on average 2.5 tufts per cell. Which rule: the ground texture at the spot (splat map: the two
// strongest textures and their blend), then a rule of that texture picked by density.
// Then: a density BUDGET by distance: up to fullDensity meters everything is drawn; beyond, at most
// budget * fullDensity / distance tufts per square meter (3 per m² at 15 m, 1.1 at 40 m, 0.3 at 150 m), fading out
// over the last quarter of the radius. A dense meadow is thinned to the budget; a sparse forest floor fits in it,
// so its ferns are there just as far out as the grass (thinning every rule by the same fraction made sparse,
// big plants visibly grow in near the camera). Tufts that first appear far away are drawn bigger,
// growing in from size 0 as you come closer (no popping), no foliage on steep slopes, and only tufts inside the view are written out
// (+ counted in the indirect draw arguments).

struct Params {
  radius: f32,        // meters: nothing beyond
  splatSpacing: f32,  // meters between splat texels
  maxInstances: u32,
  seed: u32,
  origin: vec2<i32>,  // world cell of grid cell (0, 0)
  grid: vec2<u32>,    // cells in x and z (the rectangle around what the view can see)
  maxSlope: f32,      // cos of the steepest slope with foliage (normal.y)
  fullDensity: f32,   // meters: everything is drawn up to here
  budget: f32,        // tufts per m² allowed at fullDensity meters (falls with 1 / distance beyond)
  pad1: f32,
}

struct Rule {
  card: f32,     // layer in the foliage card texture array
  density: f32,  // per square meter (0 = no rule)
  hMin: f32,     // height range, meters
  hMax: f32,
  shore: f32,    // 1 = only near water (density x the shore map), 0 = everywhere
  shape: f32,    // 0 = tuft (upright crossed cards), 1 = rosette (fronds leaning out, ferns)
  pad1: f32,
  pad2: f32,
}

struct Tuft {
  posYaw: vec4f,       // base position, yaw (radians)
  sizeCard: vec4f,     // height, card layer, brightness, shape (0 tuft, 1 rosette)
}

@group(1) @binding(0) var heights: texture_2d<u32>;  // terrain heightmap, r16uint steps (heightValue), 1 texel per meter
@group(1) @binding(1) var splat: texture_2d<u32>;    // A layer, B layer, weight of B (0..255), hole
@group(1) @binding(2) var<storage, read> rules: array<Rule>; // 4 per terrain texture layer
@group(1) @binding(3) var<storage, read_write> tufts: array<Tuft>;
@group(1) @binding(4) var<storage, read_write> args: array<atomic<u32>>; // drawIndirect: 18, count, 0, 0
@group(1) @binding(5) var<uniform> prm: Params;
@group(1) @binding(6) var shoreMap: texture_2d<f32>;
// shoreMap: 1 = in water (nothing grows), else ~1 = at the water's edge .. 0 = away from water (same grid as splat)
// cave openings (as in common/terrainGround.wgsl): one texel per 32 m tile (0 = none, else atlas layer + 1), and per
// tile 129 x 129 samples 0.25 m apart, value = meters to the opening's edge * 0.5 + 0.5 (< 0.5 = inside)
@group(1) @binding(7) var holePages: texture_2d<u32>;
@group(1) @binding(8) var holeAtlas: texture_2d_array<f32>;

// inside (or within 0.3 m of) a cave opening: nothing grows there (the terrain is cut away)
fn inOpening(xz: vec2f) -> bool {
  let t = vec2<i32>(floor(xz / 32.0));
  let dims = vec2<i32>(textureDimensions(holePages));
  if (any(t < vec2<i32>(0)) || any(t >= dims)) {
    return false;
  }
  let page = textureLoad(holePages, t, 0).r;
  if (page == 0u) {
    return false;
  }
  let local = (xz - vec2f(t) * 32.0) * 4.0;
  let i = clamp(vec2<i32>(round(local)), vec2<i32>(0), vec2<i32>(128));
  return textureLoad(holeAtlas, i, i32(page - 1u), 0).r * 2.0 - 1.0 < 0.3;
}

const SLOTS = 8u;
const RULES_PER_LAYER = 4u;
const MAX_TUFT = 3.0; // meters: tallest tuft after the far-away enlargement (reeds; for the cell test)

// could a sphere (world center, radius r) be on screen? Clip space: on screen = |x| <= w and |y| <= w;
// r meters to the side = r / tan(half field of view) in clip units (see the explanation in the docs)
fn inView(center: vec3f, r: f32) -> bool {
  let c = frame.viewProj * vec4f(center, 1.0);
  return c.w >= -r && abs(c.x) <= c.w + r / frame.camRight.w && abs(c.y) <= c.w + r / frame.camUp.w;
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

// random 0..1 from a cell, slot and purpose
fn rnd(c: vec2<i32>, slot: u32, what: u32) -> f32 {
  let h = pcg(bitcast<u32>(c.x) ^ pcg(bitcast<u32>(c.y) ^ pcg(slot * 16u + what + prm.seed)));
  return f32(h) / 4294967295.0;
}

// Height of the full-detail terrain mesh (2 m cells, two triangles split along the (i+1, j)-(i, j+1) diagonal, as
// common/terrainGround.wgsl heightTriangle): tufts stand on the ground as drawn, not on the finer 1 m heightmap.
const TERRAIN_STEP = 2u;
fn groundAt(xz: vec2f) -> f32 {
  let s = f32(TERRAIN_STEP);
  let dims = vec2f(textureDimensions(heights));
  let p = clamp(xz, vec2f(0.0), dims - 1.0 - s * 0.001) / s;
  let i = vec2u(floor(p)) * TERRAIN_STEP;
  let f = p - floor(p);
  let a = heightValue(textureLoad(heights, i, 0).r);
  let b = heightValue(textureLoad(heights, i + vec2u(TERRAIN_STEP, 0u), 0).r);
  let c = heightValue(textureLoad(heights, i + vec2u(0u, TERRAIN_STEP), 0).r);
  if (f.x + f.y <= 1.0) {
    return a + (b - a) * f.x + (c - a) * f.y;
  }
  let d = heightValue(textureLoad(heights, i + vec2u(TERRAIN_STEP), 0).r);
  return d + (c - d) * (1.0 - f.x) + (b - d) * (1.0 - f.y);
}

@compute @workgroup_size(8, 8)
fn place(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= prm.grid.x || gid.y >= prm.grid.y) {
    return;
  }
  let cell = prm.origin + vec2<i32>(gid.xy);
  let worldSize = vec2f(textureDimensions(heights)) - 1.0;
  let splatDims = vec2<i32>(textureDimensions(splat));
  let cam = frame.camPos.xyz;
  // whole cell: too far (real 3D distance: flying high above the ground shows no foliage), or nothing of it
  // can be on screen -> done (most cells of the rectangle outside the view)
  let mid = vec2f(cell) + 0.5;
  let midY = heightValue(textureLoad(heights, vec2u(clamp(mid, vec2f(0.0), worldSize)), 0).r);
  if (distance(vec3f(mid.x, midY, mid.y), cam) > prm.radius + 2.0) {
    return;
  }
  if (!inView(vec3f(mid.x, midY + MAX_TUFT * 0.5, mid.y), 0.75 + MAX_TUFT)) {
    return;
  }

  for (var s = 0u; s < SLOTS; s++) {
    let p = vec2f(cell) + vec2f(rnd(cell, s, 0u), rnd(cell, s, 1u));
    if (any(p < vec2f(1.0)) || any(p > worldSize - 1.0)) {
      continue;
    }
    if (inOpening(p)) {
      continue;
    }
    let ground = groundAt(p);
    let dist = distance(vec3f(p.x, ground, p.y), cam); // 3D: from high up, the ground is far away
    if (dist > prm.radius) {
      continue;
    }
    // ground texture here: nearest splat texel at a slightly jittered spot (softens the 2 m texel squares)
    let jitter = (vec2f(rnd(cell, s, 2u), rnd(cell, s, 3u)) - 0.5) * prm.splatSpacing;
    let t = clamp(vec2<i32>(floor((p + jitter) / prm.splatSpacing + 0.5)), vec2<i32>(0), splatDims - 1);
    let sp = textureLoad(splat, t, 0);
    let layer = select(sp.x, sp.y, rnd(cell, s, 4u) < f32(sp.z) / 255.0);
    // the rules of that texture (shore rules only as much as the shore map says): does slot s exist at their
    // total density, and which rule is it?
    let shore = textureLoad(shoreMap, t, 0).r;
    if (shore > 0.999) {
      continue; // in water (shore map 255): no plants inside rivers / lakes, only along the banks
    }
    var dens: array<f32, 4>;
    var total = 0.0;
    for (var r = 0u; r < RULES_PER_LAYER; r++) {
      let rr = rules[layer * RULES_PER_LAYER + r];
      dens[r] = rr.density * select(1.0, shore, rr.shore > 0.5);
      total += dens[r];
    }
    if (f32(s) + rnd(cell, s, 5u) >= total) {
      continue;
    }
    var pick = rnd(cell, s, 6u) * total;
    var rule = rules[layer * RULES_PER_LAYER];
    for (var r = 0u; r < RULES_PER_LAYER; r++) {
      if (dens[r] <= 0.0) {
        continue;
      }
      rule = rules[layer * RULES_PER_LAYER + r];
      if (pick < dens[r]) {
        break;
      }
      pick -= dens[r];
    }
    // thinner with distance: full density up to fullDensity, then fullDensity / distance, fading to 0 over the
    // last quarter of the radius. Each tuft has its own number `own` (0..1): it exists where chance > own, so it
    // first appears at the distance where chance = own (a tuft with own = 0.3 appears at 15 / 0.3 = 50 m).
    // Grow-in: from size 0 there to full size once the chance is 25% above its number (20% closer), so nothing
    // pops up; at the radius edge it shrinks away the same way. `raw` is not capped at 1: inside 15 m every tuft
    // is at full size.
    // tall plants get more of the budget (in proportion to their height, up to 4x): a 1.7 m reed or a fern is
    // seen much further than a 0.4 m grass tuft
    let boost = clamp(rule.hMax / 0.6, 1.0, 4.0);
    let allowed = prm.budget * prm.fullDensity / max(dist, 1e-3) * boost; // tufts per m² the budget allows here
    let raw = allowed / max(total, 1e-3) * (1.0 - smoothstep(prm.radius * 0.75, prm.radius, dist));
    let own = rnd(cell, s, 7u);
    if (own >= raw) {
      continue;
    }
    let grow = smoothstep(1.0, 1.25, raw / max(own, 1e-4));
    // no foliage on steep ground
    let gx = groundAt(p + vec2f(1.0, 0.0)) - groundAt(p - vec2f(1.0, 0.0));
    let gz = groundAt(p + vec2f(0.0, 1.0)) - groundAt(p - vec2f(0.0, 1.0));
    if (normalize(vec3f(-gx, 2.0, -gz)).y < prm.maxSlope) {
      continue;
    }
    // tufts that show up far away (small `own`) are bigger, up to 1.4x: the thin far field still reads as grass.
    // Fixed per tuft (not by the current distance), so no tuft changes size as you walk toward it.
    let height = mix(rule.hMin, rule.hMax, rnd(cell, s, 8u)) * grow * (1.0 + 0.4 * (1.0 - smoothstep(0.0, 0.5, own)));
    let base = vec3f(p.x, ground - 0.05, p.y);
    // inside the view? (a sphere around the tuft against the 4 side planes of the camera, in clip space)
    if (!inView(base + vec3f(0.0, height * 0.5, 0.0), height * 0.8)) {
      continue;
    }
    let i = atomicAdd(&args[1], 1u);
    if (i >= prm.maxInstances) {
      atomicSub(&args[1], 1u); // list full: keep the count = what was written
      return;
    }
    tufts[i].posYaw = vec4f(base, rnd(cell, s, 9u) * 6.2831853);
    tufts[i].sizeCard = vec4f(height, rule.card, 0.85 + 0.15 * rnd(cell, s, 10u), rule.shape);
  }
}
