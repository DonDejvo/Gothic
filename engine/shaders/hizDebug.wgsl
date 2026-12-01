// Debug: one level of the Hi-Z pyramid (hiz.wgsl) shown as a small picture in the bottom-left corner
// (like the top-down map). Each texel is drawn as a flat block (textureLoad, no filtering), so the level's
// real resolution is visible. The picture covers the whole view, shrunk.
//   gray = distance of the FARTHEST surface under that block, log scale: white = near, dark = ~2 km
//   blue = sky (depth 0: nothing drawn somewhere under the block, so nothing behind it can be hidden)

struct Params {
  level: u32,
  near: f32,
  pad0: f32,
  pad1: f32,
  rect: vec4f, // where the picture is drawn, in framebuffer pixels: x, y, width, height
}

@group(0) @binding(0) var hiz: texture_2d<f32>;
@group(0) @binding(1) var<uniform> prm: Params;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // one triangle covering the screen
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = (pos.xy - prm.rect.xy) / prm.rect.zw; // 0..1 across the picture
  let dims = vec2f(textureDimensions(hiz, prm.level));
  let t = vec2u(clamp(uv * dims, vec2f(0.0), dims - 1.0));
  let depth = textureLoad(hiz, t, prm.level).r;
  if (depth <= 0.0) {
    return vec4f(0.25, 0.45, 0.9, 1.0);
  }
  // reversed Z: depth = near / distance
  let dist = prm.near / depth;
  let g = 1.0 - clamp(log2(max(dist, 1.0)) / 11.0, 0.0, 1.0); // 1 m = white, 2048 m = black
  // thin darker lines on block borders (only where blocks are big enough to see)
  let f = fract(uv * dims);
  let px = dims / prm.rect.zw; // one picture pixel in texel units
  let border = select(1.0, 0.8, any(f < px) && px.x < 0.25);
  return vec4f(vec3f(g * border), 1.0);
}
