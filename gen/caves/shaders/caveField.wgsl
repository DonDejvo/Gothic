// Cave density field on a 3D grid: negative = air (inside the cave), positive = rock.
// The value is roughly the distance in meters to the cave wall ("signed distance").
//
// Shapes (3 vec4 each, see gen/caves/caveGenerator.js):
//   [0] = a.xyz, radius at a     [1] = b.xyz, radius at b
//   [2] = x: kind (0 chamber, 1 tunnel, 2 entrance), y: floor height (tubes: at a), z: tubes: floor height at b
//   chamber: sphere around a, cut flat below the floor height
//   tunnel / entrance: tube from a to b, radius changing from ra to rb
// All shapes are joined with a smooth minimum, so tunnels flow into chambers without sharp creases.
//
// Only entrances may break through the ground. Everything else is capped at the surface: where a
// chamber reaches up to the ground, the mesh gets a ceiling there (the terrain is only drawn from above).

struct Params {
  origin: vec4f,        // xyz = world position of corner (0,0,0), w = meters between corners
  dims: vec4<u32>,      // corners per axis (x, y, z), w = number of shapes
  noise: vec4f,         // x = roughness amplitude (m), y = roughness size (m), z = smooth-join width (m)
  seed: vec4<u32>,      // x = seed, y = number of entrance holes
  ground: vec4f,        // xy = world x, z of the ground patch's first sample (1 m apart)
  groundDims: vec4<u32>,// xy = samples per row, rows
}

@group(0) @binding(0) var<uniform> prm: Params;
@group(0) @binding(1) var<storage, read> shapes: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> field: array<f32>;
@group(0) @binding(3) var<storage, read> ground: array<f32>; // terrain heights around the cave

fn groundAt(xz: vec2f) -> f32 {
  let n = vec2f(prm.groundDims.xy) - 1.0;
  let q = clamp(xz - prm.ground.xy, vec2f(0.0), n);
  let i = vec2<u32>(min(floor(q), n - 1.0));
  let f = q - vec2f(i);
  let w = prm.groundDims.x;
  let h00 = ground[i.y * w + i.x];
  let h10 = ground[i.y * w + i.x + 1u];
  let h01 = ground[(i.y + 1u) * w + i.x];
  let h11 = ground[(i.y + 1u) * w + i.x + 1u];
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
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

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let dims = prm.dims.xyz;
  if (any(gid >= dims)) {
    return;
  }
  let p = prm.origin.xyz + vec3f(gid) * prm.origin.w;

  var d = 1e9;
  var shaft = 1e9; // distance to the nearest entrance tube
  for (var s = 0u; s < prm.dims.w; s++) {
    let A = shapes[s * 3u];
    let B = shapes[s * 3u + 1u];
    let K = shapes[s * 3u + 2u];
    var ds: f32;
    if (K.x < 0.5) {
      // chamber: inside the sphere AND above the floor plane (max = intersection of the two)
      ds = max(length(p - A.xyz) - A.w, K.y - p.y);
    } else {
      let c = capsule(p, A.xyz, B.xyz, A.w, B.w);
      // the floor slopes evenly from the floor height at a to the one at b (rock below it)
      ds = max(c.x, mix(K.y, K.z, c.y) - p.y);
      if (K.x > 1.5) {
        shaft = min(shaft, ds);
      }
    }
    d = smin(d, ds, prm.noise.z);
  }

  // rough walls: push the surface in and out by up to `amplitude` meters
  d += prm.noise.x * fbm3(p / prm.noise.y);

  // Air only below the ground, or inside an entrance tube (with room for the wall roughness).
  let below = p.y - groundAt(p.xz);
  // Outside the entrance tubes the cave is capped 0.3 m BELOW the ground: a whole, smooth ceiling just under the
  // terrain (capping exactly at the ground left the cut at the ground to keep / drop those triangles at random:
  // ragged pieces hanging around a mouth, seen from inside). The mouth and the terrain hole = the tube only.
  d = max(d, min(below + 0.3, shaft - prm.noise.x - 0.5));

  field[gid.x + dims.x * (gid.y + dims.y * gid.z)] = d;
}
