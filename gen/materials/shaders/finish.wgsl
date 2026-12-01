// Shared last step for every texture: normal map + ambient occlusion from the height, then pack
// everything into the two exported images (see docs/formats.md, texture library):
//   A = albedo.rgb, height   (cards: albedo.rgb, alpha = coverage)
//   B = normal along +u (x), normal along +v (y), roughness, ambient occlusion

struct Finish {
  size: u32,
  withAlpha: u32, // 1 = cards: A.a = coverage (alphaIn) instead of height
  bump: f32,     // how strongly height differences tilt the normal
  aoAmount: f32,
}

@group(0) @binding(0) var<uniform> fin: Finish;
@group(0) @binding(1) var<storage, read> surface: array<vec4f>;
@group(0) @binding(2) var<storage, read> roughIn: array<f32>;
@group(0) @binding(3) var outA: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var outB: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(5) var<storage, read> alphaIn: array<f32>;

// wraps around the edges, so normals and AO also tile
fn at(x: i32, y: i32) -> u32 {
  let n = i32(fin.size);
  return u32(((y % n) + n) % n) * fin.size + u32(((x % n) + n) % n);
}

fn H(x: i32, y: i32) -> f32 {
  return surface[at(x, y)].a;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= fin.size || gid.y >= fin.size) {
    return;
  }
  let x = i32(gid.x);
  let y = i32(gid.y);
  let s = surface[at(x, y)];

  // Slope from the neighbours left/right and up/down. Scaled by size/512 so a 1024 texture
  // looks as bumpy as a 512 one (twice the pixels, half the height step per pixel).
  let k = fin.bump * f32(fin.size) / 512.0 * 0.5;
  let dx = (H(x + 1, y) - H(x - 1, y)) * k;
  let dy = (H(x, y + 1) - H(x, y - 1)) * k;
  let n = normalize(vec3f(-dx, -dy, 1.0));

  // Ambient occlusion: how much the surroundings rise above this pixel (two rings of 12 samples).
  // Pixels in cracks and between stones get darker.
  var occl = 0.0;
  let r = f32(fin.size) / 512.0;
  for (var i = 0; i < 12; i++) {
    let dir = vec2f(cos(f32(i) * 0.5236), sin(f32(i) * 0.5236));
    let d1 = vec2<i32>(round(dir * 3.0 * r));
    let d2 = vec2<i32>(round(dir * 8.0 * r));
    occl += max(H(x + d1.x, y + d1.y) - s.a, 0.0);
    occl += max(H(x + d2.x, y + d2.y) - s.a, 0.0);
  }
  let ao = clamp(1.0 - occl / 24.0 * fin.aoAmount, 0.25, 1.0);

  var a = s.a;
  if (fin.withAlpha == 1u) {
    a = alphaIn[at(x, y)];
  }
  textureStore(outA, vec2<i32>(x, y), vec4f(s.rgb, a));
  textureStore(outB, vec2<i32>(x, y), vec4f(n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, roughIn[at(x, y)], ao));
}
