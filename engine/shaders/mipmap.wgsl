// One mipmap level from the level above it: each output texel = average of 2x2 input texels.
// WebGPU has no built-in "generate mipmaps", so we do it ourselves, one level at a time.

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = textureDimensions(dst);
  if (gid.x >= size.x || gid.y >= size.y) {
    return;
  }
  let p = vec2<i32>(gid.xy) * 2;
  let sum = textureLoad(src, p, 0) + textureLoad(src, p + vec2<i32>(1, 0), 0) +
            textureLoad(src, p + vec2<i32>(0, 1), 0) + textureLoad(src, p + vec2<i32>(1, 1), 0);
  textureStore(dst, vec2<i32>(gid.xy), sum * 0.25);
}
