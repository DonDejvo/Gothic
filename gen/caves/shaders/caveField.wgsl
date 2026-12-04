// Cave fields on the GPU (gen/caves/caveGenerator.js).
//
// cave(p): roughly the distance in meters to the cave wall: negative = inside the cave (air), positive = outside.
//   Shapes (3 vec4 each): [0] = a.xyz, radius at a   [1] = b.xyz, radius at b   [2] = x: kind (0 chamber, 1 tunnel
//   piece), y: part (chamber / tunnel number, for tagging triangles)
//   chamber: sphere around a, cut flat FLOOR x radius below its center (a floor to walk on)
//   tunnel piece: tube from a to b, radius ra -> rb, its round bottom cut flat the same way
//   All joined with a smooth minimum (tunnels flow into chambers), then roughness noise.
//
// rock(p) = smooth minimum of (ground height - y) and cave(p): positive = rock = below the ground AND outside the
//   cave. Its surface (rock = 0) is the terrain surface + the cave walls; where the two meet, the smooth minimum
//   rounds the edge over FILLET meters: the ground bends smoothly down into the cave. Where cave(p) >= FILLET the
//   rounding has no effect at all: there rock = ground - y exactly, the surface IS the terrain.
//
// Entry points:
//   field: one thread per grid corner -> rock, cave, part
//   mask:  one thread per (x, z) point -> cave(at the ground) - FILLET: < 0 = the terrain has a hole there

struct Params {
  origin: vec4f,        // xyz = world position of corner (0,0,0), w = meters between corners
  dims: vec4<u32>,      // corners per axis (x, y, z), w = number of shapes
  noise: vec4f,         // x = roughness amplitude (m), y = roughness size (m), z = smooth-join width (m), w = fillet (m)
  seed: vec4<u32>,      // x = seed, y = number of mask points
  ground: vec4f,        // xy = world x, z of the ground patch's first sample (samples 1 m apart)
  groundDims: vec4<u32>,// xy = samples per row, rows
}

const FLOOR = 0.6; // flat floor this many radii below a chamber's center / a tunnel's axis

@group(0) @binding(0) var<uniform> prm: Params;
@group(0) @binding(1) var<storage, read> shapes: array<vec4f>;
@group(0) @binding(2) var<storage, read> ground: array<f32>; // terrain heights around the cave, 1 m apart
@group(0) @binding(3) var<storage, read_write> fieldOut: array<vec2f>; // per corner: rock, cave
@group(0) @binding(4) var<storage, read_write> partOut: array<u32>;    // per corner: nearest part
@group(0) @binding(5) var<storage, read> points: array<vec2f>;         // mask: world x, z
@group(0) @binding(6) var<storage, read_write> maskOut: array<f32>;    // mask: cave(ground) - fillet

const TERRAIN_STEP = 2u; // meters between full-detail terrain mesh vertices (engine/world/quadtree.js)

// Terrain height exactly as the full-detail terrain mesh has it: two triangles per 2 m cell, split along the
// diagonal from (i+1, j) to (i, j+1) (engine/world/heightmap.js sampleTriangle, engine/render/terrainPass.js).
// The patch's first sample sits on a 32 m tile corner, so its 2 m cells are the terrain's.
fn groundAt(xz: vec2f) -> f32 {
  let s = f32(TERRAIN_STEP);
  let n = vec2f(prm.groundDims.xy) - 1.0;
  let q = clamp(xz - prm.ground.xy, vec2f(0.0), n - s - 1e-4);
  let c = floor(q / s) * s;
  let i = vec2<u32>(c);
  let f = (q - c) / s;
  let w = prm.groundDims.x;
  let d = TERRAIN_STEP;
  let h00 = ground[i.y * w + i.x];
  let h10 = ground[i.y * w + i.x + d];
  let h01 = ground[(i.y + d) * w + i.x];
  let h11 = ground[(i.y + d) * w + i.x + d];
  if (f.x + f.y <= 1.0) {
    return h00 + (h10 - h00) * f.x + (h01 - h00) * f.y;
  }
  return h11 + (h01 - h11) * (1.0 - f.x) + (h10 - h11) * (1.0 - f.y);
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn grad3(c: vec3<i32>) -> vec3f {
  let h = pcg(bitcast<u32>(c.x) ^ pcg(bitcast<u32>(c.y) ^ pcg(bitcast<u32>(c.z) ^ pcg(prm.seed.x))));
  let a = f32(h & 0xffffu) * (6.2831853 / 65536.0);
  let z = f32(h >> 16u) * (2.0 / 65536.0) - 1.0;
  let r = sqrt(max(1.0 - z * z, 0.0));
  return vec3f(r * cos(a), r * sin(a), z);
}

// 3D gradient noise, roughly -1..1
fn noise3(p: vec3f) -> f32 {
  let i = vec3<i32>(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var n: array<f32, 8>;
  for (var c = 0; c < 8; c++) {
    let o = vec3<i32>(c & 1, (c >> 1) & 1, (c >> 2) & 1);
    n[c] = dot(grad3(i + o), f - vec3f(o));
  }
  let x00 = mix(n[0], n[1], u.x);
  let x10 = mix(n[2], n[3], u.x);
  let x01 = mix(n[4], n[5], u.x);
  let x11 = mix(n[6], n[7], u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z) * 1.6;
}

fn fbm3(p: vec3f) -> f32 {
  return (noise3(p) + 0.5 * noise3(p * 2.03 + 17.1) + 0.25 * noise3(p * 4.01 + 31.7)) / 1.75;
}

// smooth minimum: like min(a, b), but rounded over a width of k meters where the two are close
fn smin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// x = distance to the tube from a to b (radius ra -> rb), y = how far along it p is (0 at a .. 1 at b)
fn capsule(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> vec2f {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return vec2f(length(pa - ba * h) - mix(ra, rb, h), h);
}

// x = cave distance (negative = air), y = the nearest shape's part number, z = the local radius (the shapes'
// radii, weighted by how close each shape is: changes smoothly from tunnel to chamber)
fn caveShape(p: vec3f) -> vec3f {
  var d = 1e9;
  var nearest = 1e9;
  var part = 0.0;
  var rSum = 0.0;
  var wSum = 0.0;
  for (var s = 0u; s < prm.dims.w; s++) {
    let A = shapes[s * 3u];
    let B = shapes[s * 3u + 1u];
    let K = shapes[s * 3u + 2u];
    var ds: f32;
    if (K.x < 0.5) {
      ds = max(length(p - A.xyz) - A.w, (A.y - FLOOR * A.w) - p.y);
    } else {
      let c = capsule(p, A.xyz, B.xyz, A.w, B.w);
      let floorY = mix(A.y - FLOOR * A.w, B.y - FLOOR * B.w, c.y);
      ds = max(c.x, floorY - p.y);
    }
    if (ds < nearest) {
      nearest = ds;
      part = K.y;
    }
    d = smin(d, ds, prm.noise.z);
    let w = exp(-0.5 * max(ds, 0.0));
    rSum += w * 0.5 * (A.w + B.w);
    wSum += w;
  }
  // rough walls: push the surface in and out by up to `amplitude` meters
  d += prm.noise.x * fbm3(p / prm.noise.y);
  return vec3f(d, part, rSum / max(wSum, 1e-6));
}

// Walls and ceilings (natural caves, not round train tunnels): noise in three sizes, stretched vertically so it
// hangs down. Everything scales with the local radius r (bigger halls = bigger features), sizes never below what
// the grid can show (2 grid steps for lumps / ribs, 1.3 for bumps; grid step = prm.origin.w, 2 m):
//   big lumps:   spacing 0.7 r, amplitude 0.3 r    (12 m hall: +-3.6 m, 4.5 m tunnel: +-1.35 m)
//   rock ribs:   spacing 0.25 r, amplitude 0.11 r  (1 - |noise| = sharp crests: ridges)
//   small bumps: spacing 0.1 r, amplitude 0.035 r
// > 0 = more rock (the surface comes in), < 0 = it goes out.
fn wallNoise(p: vec3f, r: f32) -> f32 {
  let q = vec3f(p.x, p.y * 0.55, p.z); // vertical stretch
  let g = prm.origin.w;
  let big = noise3(q / max(r * 0.7, 2.0 * g) + vec3f(11.3, 5.1, 7.7));
  let rib = 1.0 - abs(noise3(q / max(r * 0.25, 2.0 * g) + vec3f(37.1, 2.9, 19.4)));
  let small = noise3(q / max(r * 0.1, 1.3 * g) + vec3f(71.9, 13.3, 3.1));
  return r * (0.3 * big + 0.11 * (rib * rib - 0.35) + 0.035 * small);
}

// The cave distance with the wall noise: x = distance (negative = air), y = part. Where is what: compare the distance
// 1.5 m lower. Ceiling: the inside lies below (smaller there); floor: rock below (bigger there); wall: about the
// same. Weight: floor 0 (stays flat and walkable), walls 0.7, ceilings 1, fading smoothly (no seams).
// Walls go both ways (the cave gets wider in places); ceilings only come DOWN (only more rock, a smooth max with 0):
// the noise never makes a cave higher, so it never breaks up through the ground.
fn cave(p: vec3f) -> vec2f {
  let c = caveShape(p);
  let down = c.x - caveShape(p - vec3f(0.0, 1.5, 0.0)).x; // ~+1.5 ceiling, ~0 wall, ~-1.5 floor
  let ceiling = smoothstep(0.0, 1.2, down);
  let weight = smoothstep(-1.2, -0.4, down) * mix(0.7, 1.0, ceiling);
  let n = wallNoise(p, c.z);
  let inward = 0.5 * (n + sqrt(n * n + 0.04)); // smooth max(n, 0)
  return vec2f(c.x + weight * mix(n, inward, ceiling), c.y);
}

@compute @workgroup_size(4, 4, 4)
fn field(@builtin(global_invocation_id) gid: vec3u) {
  let dims = prm.dims.xyz;
  if (any(gid >= dims)) {
    return;
  }
  let p = prm.origin.xyz + vec3f(gid) * prm.origin.w;
  let c = cave(p);
  let rock = smin(groundAt(p.xz) - p.y, c.x, prm.noise.w);
  let i = gid.x + dims.x * (gid.y + dims.y * gid.z);
  fieldOut[i] = vec2f(rock, c.x);
  partOut[i] = u32(c.y);
}

@compute @workgroup_size(64)
fn mask(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 65535u * 64u;
  if (i >= prm.seed.y) {
    return;
  }
  let xz = points[i];
  maskOut[i] = cave(vec3f(xz.x, groundAt(xz), xz.y)).x - prm.noise.w;
}
