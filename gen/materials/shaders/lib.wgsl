// Shared by every texture generator. A generator is a compute shader that, for each pixel, writes
// albedo (sRGB 0..1), height (0..1) and roughness (0..1). The finish pass then derives normals + AO.
//
// TILING: every noise here repeats exactly once across the texture (its lattice is wrapped with
// period = number of cells), so the output tiles without seams.

struct Config {
  size: u32,
  seed: u32,
  pad0: u32,
  pad1: u32,
}

@group(0) @binding(0) var<uniform> cfg: Config;
// Generator parameters. Which slot means what is defined per generator in gen/materials/generators.js (pack).
@group(0) @binding(1) var<uniform> P: array<vec4f, 4>;
@group(0) @binding(2) var<storage, read_write> surface: array<vec4f>; // rgb = albedo, a = height
@group(0) @binding(3) var<storage, read_write> roughOut: array<f32>;
// Only card generators (alpha cut-outs) write this: coverage 0..1 per pixel.
@group(0) @binding(4) var<storage, read_write> alphaOut: array<f32>;

// ---------- random numbers ----------

// PCG hash: scrambles a 32-bit number into an unrelated-looking one.
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

// Random number in [0, 1) for a cell (a, b). `salt` picks an independent stream, e.g. salt 1 =
// x offset, salt 2 = y offset of the same cell. The recipe's seed changes everything.
fn rnd(a: u32, b: u32, salt: u32) -> f32 {
  return f32(pcg(a ^ pcg(b ^ pcg(salt ^ pcg(cfg.seed))))) * (1.0 / 4294967296.0);
}

fn wrapCell(c: vec2<i32>, n: i32) -> vec2<u32> {
  return vec2<u32>(u32(((c.x % n) + n) % n), u32(((c.y % n) + n) % n));
}

// ---------- noise ----------

fn gradAt(c: vec2<i32>, n: i32, salt: u32) -> vec2f {
  let w = wrapCell(c, n);
  let a = rnd(w.x, w.y, salt) * 6.2831853;
  return vec2f(cos(a), sin(a));
}

// Gradient noise with n cells across the texture. Roughly -1..1.
fn gnoise(uv: vec2f, n: i32, salt: u32) -> f32 {
  let p = uv * f32(n);
  let i = vec2<i32>(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = dot(gradAt(i, n, salt), f);
  let b = dot(gradAt(i + vec2<i32>(1, 0), n, salt), f - vec2f(1.0, 0.0));
  let c = dot(gradAt(i + vec2<i32>(0, 1), n, salt), f - vec2f(0.0, 1.0));
  let d = dot(gradAt(i + vec2<i32>(1, 1), n, salt), f - vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4;
}

// Fractal sum: each octave has twice the cells and half the strength. Roughly -1..1.
fn fbm(uv: vec2f, n: i32, octaves: i32, salt: u32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var cells = n;
  for (var o = 0; o < octaves; o++) {
    sum += gnoise(uv, cells, salt + u32(o) * 31u) * amp;
    norm += amp;
    amp *= 0.5;
    cells *= 2;
  }
  return sum / norm;
}

// Like fbm but folded into sharp crests (good for rock). 0..1.
fn ridged(uv: vec2f, n: i32, octaves: i32, salt: u32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var norm = 0.0;
  var cells = n;
  for (var o = 0; o < octaves; o++) {
    let v = 1.0 - abs(gnoise(uv, cells, salt + u32(o) * 37u));
    sum += v * v * amp;
    norm += amp;
    amp *= 0.5;
    cells *= 2;
  }
  return sum / norm;
}

fn n01(v: f32) -> f32 {
  return clamp(v * 0.5 + 0.5, 0.0, 1.0);
}

// Cellular (Worley) noise: one random point per cell; f1/f2 = distance to the nearest / second
// nearest point (in cell units). f2 - f1 is ~0 on the border between two cells: stones, cracks.
struct Cell {
  f1: f32,
  f2: f32,
  id: vec2<u32>,   // wrapped cell index of the nearest point: use it to give each cell its own random values
  center: vec2f,   // nearest point, in cell units (same space as uv * n)
}

fn worley(uv: vec2f, n: i32, jitter: f32, salt: u32) -> Cell {
  let p = uv * f32(n);
  let i = vec2<i32>(floor(p));
  var r: Cell;
  r.f1 = 1e9;
  r.f2 = 1e9;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let c = i + vec2<i32>(dx, dy);
      let w = wrapCell(c, n);
      let o = vec2f(rnd(w.x, w.y, salt), rnd(w.x, w.y, salt + 1u));
      let pt = vec2f(c) + 0.5 + (o - 0.5) * jitter;
      let d = length(p - pt);
      if (d < r.f1) {
        r.f2 = r.f1;
        r.f1 = d;
        r.id = w;
        r.center = pt;
      } else if (d < r.f2) {
        r.f2 = d;
      }
    }
  }
  return r;
}

// Distance from p to the segment a-b (x), and how far along it the closest point is (y: 0 at a, 1 at b).
fn segment(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
  let ab = b - a;
  let t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
  return vec2f(length(p - (a + ab * t)), t);
}

// ---------- pixel helpers ----------

fn uvOf(gid: vec3u) -> vec2f {
  return (vec2f(gid.xy) + 0.5) / f32(cfg.size);
}

fn writeOut(gid: vec3u, albedo: vec3f, height: f32, rough: f32) {
  let i = gid.y * cfg.size + gid.x;
  surface[i] = vec4f(clamp(albedo, vec3f(0.0), vec3f(1.0)), clamp(height, 0.0, 1.0));
  roughOut[i] = clamp(rough, 0.0, 1.0);
}

// Card generators: like writeOut, plus coverage (alpha). Height is only used for the normal map.
fn writeCard(gid: vec3u, albedo: vec3f, height: f32, rough: f32, a: f32) {
  writeOut(gid, albedo, height, rough);
  alphaOut[gid.y * cfg.size + gid.x] = clamp(a, 0.0, 1.0);
}
