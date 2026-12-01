// Terrain generator: world.json (packed by gen/terrain/prepare.js) -> heightmap + splat map.
//
// Three passes, run in this order (each one reads what the previous wrote):
//   basePass   (1 m grid)  areas -> base height (+ detail bump settings) per sample
//   finalPass  (1 m grid)  lines level/carve the base, detail bumps added -> heights
//   splatPass  (2 m grid)  terrain types -> textures, steep slopes -> cliff texture, holes -> splat
//
// World meters = heightmap sample index (1 m spacing), so sample (i, j) is at x = i, z = j.

struct Params {
  size: u32,         // heightmap samples per side (2049)
  splatSize: u32,    // splat samples per side (1025, 2 m apart)
  seed: u32,
  pad0: u32,
  areaOffset: u32,
  areaCount: u32,
  lineOffset: u32,
  lineCount: u32,
  typeOffset: u32,
  typeCount: u32,
  pad1: u32,
  pad2: u32,
  holeOffset: u32,
  holeCount: u32,
  slopeTexture: u32,
  textureCount: u32,
  slopeFrom: f32,    // degrees
  slopeTo: f32,
  rowOffset: u32,    // passes run in bands of rows (long GPU jobs get killed by the OS)
  pointCount: u32,  // regionPass: number of points
}

@group(0) @binding(0) var<uniform> prm: Params;
@group(0) @binding(1) var<storage, read> scene: array<f32>;
@group(0) @binding(2) var<storage, read_write> base: array<vec4f>;  // height, detail amplitude, detail scale, -
@group(0) @binding(3) var<storage, read_write> heights: array<f32>;
@group(0) @binding(5) var<storage, read_write> splat: array<u32>;   // bytes: texture A, texture B, weight of B, hole
@group(0) @binding(7) var<storage, read> points: array<vec2f>;     // regionPass: x, z of each cave vertex
@group(0) @binding(8) var<storage, read_write> regions: array<u32>; // regionPass: bytes texture A, texture B, weight of B, 0

const AREA_STRIDE = 24u;
const LINE_STRIDE = 16u;
const TYPE_STRIDE = 8u;
const MAX_AREAS = 128u;
const MAX_TYPES = 16u;

fn S(i: u32) -> f32 { return scene[i]; }
fn U(i: u32) -> u32 { return u32(scene[i]); }
fn V2(i: u32) -> vec2f { return vec2f(scene[i], scene[i + 1u]); }

// ---------------------------------------------------------------- noise (world space, not tiling)

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn gradW(c: vec2<i32>, salt: u32) -> vec2f {
  let h = pcg(bitcast<u32>(c.x) ^ pcg(bitcast<u32>(c.y) ^ pcg(salt)));
  let a = f32(h) * (6.2831853 / 4294967296.0);
  return vec2f(cos(a), sin(a));
}

fn noiseW(p: vec2f, salt: u32) -> f32 {
  let i = vec2<i32>(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = dot(gradW(i, salt), f);
  let b = dot(gradW(i + vec2<i32>(1, 0), salt), f - vec2f(1.0, 0.0));
  let c = dot(gradW(i + vec2<i32>(0, 1), salt), f - vec2f(0.0, 1.0));
  let d = dot(gradW(i + vec2<i32>(1, 1), salt), f - vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4;
}

// roughly -1..1
fn fbmW(p: vec2f, octaves: i32, salt: u32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var q = p;
  for (var o = 0; o < octaves; o++) {
    sum += noiseW(q, salt + u32(o) * 101u) * amp;
    norm += amp;
    amp *= 0.5;
    q = q * 2.0 + vec2f(13.7, 7.3);
  }
  return sum / norm;
}

// ---------------------------------------------------------------- geometry

// distance from p to segment a-b, and the closest point on it
struct SegHit {
  d: f32,
  q: vec2f,
}

fn segment(p: vec2f, a: vec2f, b: vec2f) -> SegHit {
  let ab = b - a;
  let t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
  var r: SegHit;
  r.q = a + ab * t;
  r.d = length(p - r.q);
  return r;
}

// distance to a box (0 inside); cheap lower bound for the distance to anything inside it
fn boxDist(p: vec2f, mn: vec2f, mx: vec2f) -> f32 {
  return length(max(max(mn - p, p - mx), vec2f(0.0)));
}

// signed distance to a polygon: negative inside, positive outside
fn polySigned(start: u32, count: u32, p: vec2f) -> f32 {
  var d = 1e20;
  var inside = false;
  for (var k = 0u; k < count; k++) {
    let a = V2(start + k * 2u);
    let b = V2(start + ((k + 1u) % count) * 2u);
    d = min(d, segment(p, a, b).d);
    if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return select(d, -d, inside);
}

// ---------------------------------------------------------------- areas

// height model of one area, see gen/terrain/heightModel.js
fn areaHeight(a: u32, p: vec2f) -> f32 {
  let kind = U(a + 4u);
  var h = S(a + 9u);
  if (kind >= 1u) {
    let sc = S(a + 14u);
    let q = (p - vec2f(S(a + 12u), S(a + 13u))) / sc;
    h += S(a + 10u) * q.x + S(a + 11u) * q.y;
    if (kind == 2u) {
      let start = U(a + 2u);
      let count = U(a + 3u);
      for (var k = 0u; k < count; k++) {
        let c = start + k * 3u;
        let r = length(p - vec2f(S(c), S(c + 1u))) / sc;
        if (r > 1e-6) {
          h += S(c + 2u) * r * r * log(r);
        }
      }
    }
  }
  return clamp(h, S(a + 7u), S(a + 8u));
}

var<private> areaDist: array<f32, 128>;
var<private> areaH: array<f32, 128>;
var<private> typeW: array<f32, 16>; // weight of each terrain type at the current point

struct Blend {
  height: f32,
  amp: f32,
  scale: f32,
}

// Height, detail settings and terrain type weights at p from all areas.
//  1. Gap fill: every area contributes by distance (weight 1 / (d^2 + 1)), so land covered by
//     no area gets a smooth mix of its neighbours.
//  2. Areas painted on top in list order: inside an area (deeper than edge/2) it fully replaces
//     what is below; across its border the two blend over `edge` meters.
fn evalAreas(p: vec2f) -> Blend {
  for (var t = 0u; t < MAX_TYPES; t++) {
    typeW[t] = 0.0;
  }
  var r: Blend;
  r.height = 0.0;
  r.amp = 0.0;
  r.scale = 10.0;
  let n = min(prm.areaCount, MAX_AREAS);
  var sumW = 0.0;
  var gh = 0.0;
  var ga = 0.0;
  var gs = 0.0;
  for (var i = 0u; i < n; i++) {
    let a = prm.areaOffset + i * AREA_STRIDE;
    let halfEdge = S(a + 6u) * 0.5;
    let bd = boxDist(p, vec2f(S(a + 17u), S(a + 18u)), vec2f(S(a + 19u), S(a + 20u)));
    var s = bd; // far from the box: its distance is good enough for the gap fill
    if (bd <= halfEdge + 1.0) {
      s = polySigned(U(a), U(a + 1u), p);
    }
    let h = areaHeight(a, p);
    areaDist[i] = s;
    areaH[i] = h;
    let d = max(s, 0.0);
    let w = 1.0 / (d * d + 1.0);
    sumW += w;
    gh += w * h;
    ga += w * S(a + 15u);
    gs += w * S(a + 16u);
    typeW[min(U(a + 5u), MAX_TYPES - 1u)] += w;
  }
  if (sumW <= 0.0) {
    return r;
  }
  r.height = gh / sumW;
  r.amp = ga / sumW;
  r.scale = gs / sumW;
  for (var t = 0u; t < MAX_TYPES; t++) {
    typeW[t] /= sumW;
  }
  for (var i = 0u; i < n; i++) {
    let a = prm.areaOffset + i * AREA_STRIDE;
    let halfEdge = max(S(a + 6u), 0.01) * 0.5;
    let alpha = 1.0 - smoothstep(-halfEdge, halfEdge, areaDist[i]);
    if (alpha > 0.0) {
      r.height = mix(r.height, areaH[i], alpha);
      r.amp = mix(r.amp, S(a + 15u), alpha);
      r.scale = mix(r.scale, S(a + 16u), alpha);
      for (var t = 0u; t < MAX_TYPES; t++) {
        typeW[t] *= 1.0 - alpha;
      }
      typeW[min(U(a + 5u), MAX_TYPES - 1u)] += alpha;
    }
  }
  return r;
}

// ---------------------------------------------------------------- lines

// how strongly line l covers p (1 inside its width, fading to 0 over `edge`), and the closest
// point on its centre line
struct LineHit {
  cover: f32,
  q: vec2f,
}

fn lineCover(l: u32, p: vec2f) -> LineHit {
  var r: LineHit;
  r.cover = 0.0;
  let halfW = S(l + 3u) * 0.5;
  let edge = max(S(l + 4u), 0.01);
  if (boxDist(p, vec2f(S(l + 9u), S(l + 10u)), vec2f(S(l + 11u), S(l + 12u))) > halfW + edge) {
    return r;
  }
  let start = U(l);
  let count = U(l + 1u);
  var best = 1e20;
  for (var k = 0u; k + 1u < count; k++) {
    let hit = segment(p, V2(start + k * 2u), V2(start + (k + 1u) * 2u));
    if (hit.d < best) {
      best = hit.d;
      r.q = hit.q;
    }
  }
  r.cover = 1.0 - smoothstep(halfW, halfW + edge, best);
  return r;
}

// ---------------------------------------------------------------- pass 1: base height from areas

@compute @workgroup_size(8, 8)
fn basePass(@builtin(global_invocation_id) gid: vec3u) {
  let y = gid.y + prm.rowOffset;
  if (gid.x >= prm.size || y >= prm.size) {
    return;
  }
  let b = evalAreas(vec2f(f32(gid.x), f32(y)));
  base[y * prm.size + gid.x] = vec4f(b.height, b.amp, b.scale, 0.0);
}

fn baseHeightAt(q: vec2f) -> f32 {
  let maxI = f32(prm.size - 1u);
  let c = clamp(q, vec2f(0.0), vec2f(maxI));
  let i = vec2<u32>(min(floor(c), vec2f(maxI - 1.0)));
  let f = c - vec2f(i);
  let n = prm.size;
  let h00 = base[i.y * n + i.x].x;
  let h10 = base[i.y * n + i.x + 1u].x;
  let h01 = base[(i.y + 1u) * n + i.x].x;
  let h11 = base[(i.y + 1u) * n + i.x + 1u].x;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

// ---------------------------------------------------------------- pass 2: lines, detail

@compute @workgroup_size(8, 8)
fn finalPass(@builtin(global_invocation_id) gid: vec3u) {
  let y = gid.y + prm.rowOffset;
  if (gid.x >= prm.size || y >= prm.size) {
    return;
  }
  let idx = y * prm.size + gid.x;
  let p = vec2f(f32(gid.x), f32(y));
  let b = base[idx];
  var h = b.x;
  var amp = b.y;
  var sc = b.z;

  for (var j = 0u; j < prm.lineCount; j++) {
    let l = prm.lineOffset + j * LINE_STRIDE;
    let hit = lineCover(l, p);
    if (hit.cover > 0.0) {
      // level across the line: pull toward the base height at the closest centre-line point
      h = mix(h, baseHeightAt(hit.q), hit.cover * S(l + 5u));
      h -= S(l + 6u) * hit.cover; // carve
      amp = mix(amp, S(l + 7u), hit.cover);
      sc = mix(sc, S(l + 8u), hit.cover);
    }
  }

  h += amp * fbmW(p / max(sc, 0.5), 4, prm.seed);
  heights[idx] = h;
}

// ---------------------------------------------------------------- pass 3: splat map

fn heightAt(x: i32, y: i32) -> f32 {
  let n = i32(prm.size);
  return heights[u32(clamp(y, 0, n - 1)) * prm.size + u32(clamp(x, 0, n - 1))];
}

@compute @workgroup_size(8, 8)
fn splatPass(@builtin(global_invocation_id) gid: vec3u) {
  let y = gid.y + prm.rowOffset;
  if (gid.x >= prm.splatSize || y >= prm.splatSize) {
    return;
  }
  let idx = y * prm.splatSize + gid.x;
  let p = vec2f(f32(gid.x), f32(y)) * 2.0;

  // terrain type weights: areas, then lines on top
  _ = evalAreas(p);
  for (var j = 0u; j < prm.lineCount; j++) {
    let l = prm.lineOffset + j * LINE_STRIDE;
    let hit = lineCover(l, p);
    if (hit.cover > 0.0) {
      for (var t = 0u; t < MAX_TYPES; t++) {
        typeW[t] *= 1.0 - hit.cover;
      }
      typeW[min(U(l + 2u), MAX_TYPES - 1u)] += hit.cover;
    }
  }

  // each type -> its textures: a noise value picks among them by their weights, with soft
  // transitions where one texture's share ends and the next begins
  var texW: array<f32, 32>;
  for (var t = 0u; t < prm.typeCount; t++) {
    let w = typeW[t];
    if (w < 0.001) {
      continue;
    }
    let rec = prm.typeOffset + t * TYPE_STRIDE;
    let n = clamp(0.5 + 0.8 * fbmW(p / S(rec + 2u), 3, prm.seed + 1000u + t * 17u), 0.0, 1.0);
    let start = U(rec + 3u);
    let count = U(rec + 4u);
    var cum = 0.0;
    for (var k = 0u; k < count; k++) {
      let tex = min(U(start + k * 2u), 31u);
      let lo = cum;
      cum += S(start + k * 2u + 1u);
      let b = 0.12; // soft hand-over zone between two textures of the same type
      let enter = select(smoothstep(lo - b, lo + b, n), 1.0, k == 0u);
      let leave = select(smoothstep(cum - b, cum + b, n), 0.0, k + 1u == count);
      texW[tex] += w * (enter - leave);
    }
  }

  // steep slopes -> cliff texture (slope from the final heights)
  let hx = i32(gid.x) * 2;
  let hy = i32(y) * 2;
  let grad = vec2f(heightAt(hx + 1, hy) - heightAt(hx - 1, hy), heightAt(hx, hy + 1) - heightAt(hx, hy - 1)) * 0.5;
  let slopeDeg = degrees(atan(length(grad)));
  let sw = smoothstep(prm.slopeFrom, prm.slopeTo, slopeDeg);
  for (var t = 0u; t < 32u; t++) {
    texW[t] *= 1.0 - sw;
  }
  texW[min(prm.slopeTexture, 31u)] += sw;

  // keep the two strongest textures
  var a = 0u;
  var bIdx = 1u;
  if (texW[1] > texW[0]) {
    a = 1u;
    bIdx = 0u;
  }
  for (var t = 2u; t < prm.textureCount; t++) {
    if (texW[t] > texW[a]) {
      bIdx = a;
      a = t;
    } else if (texW[t] > texW[bIdx]) {
      bIdx = t;
    }
  }
  let wB = texW[bIdx] / max(texW[a] + texW[bIdx], 1e-6);

  let hole = 0u; // unused: cave holes come from world/caves.json

  splat[idx] = a | (bIdx << 8u) | (u32(round(wB * 255.0)) << 16u) | (hole << 24u);
}

// ---------------------------------------------------------------- caves: textures of the region above

// For each cave vertex: which terrain textures it gets. Like the splat map, but
//  - areas only: lines (paths, rivers) are painted on the surface, the ground under them is the area's;
//  - each type uses its `underground` type's textures (grass -> dirt: nothing green underground);
//  - no slope rule here (the cave shader applies it with the real surface angle).
@compute @workgroup_size(64)
fn regionPass(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x + gid.y * 65535u * 64u;
  if (idx >= prm.pointCount) {
    return;
  }
  let p = points[idx];
  _ = evalAreas(p);

  var texW: array<f32, 32>;
  for (var t = 0u; t < prm.typeCount; t++) {
    let w = typeW[t];
    if (w < 0.001) {
      continue;
    }
    let rec = prm.typeOffset + t * TYPE_STRIDE;
    let n = clamp(0.5 + 0.8 * fbmW(p / S(rec + 2u), 3, prm.seed + 1000u + t * 17u), 0.0, 1.0);
    let start = U(rec + 5u);
    let count = U(rec + 6u);
    var cum = 0.0;
    for (var k = 0u; k < count; k++) {
      let tex = min(U(start + k * 2u), 31u);
      let lo = cum;
      cum += S(start + k * 2u + 1u);
      let b = 0.12;
      let enter = select(smoothstep(lo - b, lo + b, n), 1.0, k == 0u);
      let leave = select(smoothstep(cum - b, cum + b, n), 0.0, k + 1u == count);
      texW[tex] += w * (enter - leave);
    }
  }

  var a = 0u;
  var bIdx = 1u;
  if (texW[1] > texW[0]) {
    a = 1u;
    bIdx = 0u;
  }
  for (var t = 2u; t < prm.textureCount; t++) {
    if (texW[t] > texW[a]) {
      bIdx = a;
      a = t;
    } else if (texW[t] > texW[bIdx]) {
      bIdx = t;
    }
  }
  let wB = texW[bIdx] / max(texW[a] + texW[bIdx], 1e-6);
  regions[idx] = a | (bIdx << 8u) | (u32(round(wB * 255.0)) << 16u);
}
