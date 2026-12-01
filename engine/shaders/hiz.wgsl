// Hi-Z pyramid: a mip chain of the depth buffer where every texel keeps the FARTHEST depth of the
// texels it covers (reversed Z: far = small, so "farthest" = min). Level 0 = half the screen size.
// An object is surely hidden if its nearest point is farther than the farthest depth over its
// screen rectangle (see objectCull.wgsl).
//
// Each level halves the size (rounded down); when the bigger level has an odd size, the last
// row/column of the smaller level also covers the leftover texel, so nothing is skipped.

@group(0) @binding(0) var depthTex: texture_depth_2d;               // fromDepth: the depth buffer
@group(0) @binding(1) var srcTex: texture_2d<f32>;                  // reduce: the previous level
@group(0) @binding(2) var dst: texture_storage_2d<r32float, write>;

fn span(id: u32, dstSize: u32, srcSize: u32) -> u32 {
  return select(2u, 3u, id == dstSize - 1u && (srcSize & 1u) == 1u);
}

@compute @workgroup_size(8, 8)
fn fromDepth(@builtin(global_invocation_id) id: vec3u) {
  let dstSize = textureDimensions(dst);
  if (id.x >= dstSize.x || id.y >= dstSize.y) {
    return;
  }
  let srcSize = textureDimensions(depthTex);
  var m = 1.0; // nearest possible: anything is farther
  for (var j = 0u; j < span(id.y, dstSize.y, srcSize.y); j++) {
    for (var i = 0u; i < span(id.x, dstSize.x, srcSize.x); i++) {
      let c = min(id.xy * 2u + vec2u(i, j), srcSize - 1u);
      m = min(m, textureLoad(depthTex, c, 0));
    }
  }
  textureStore(dst, id.xy, vec4f(m, 0.0, 0.0, 0.0));
}

@compute @workgroup_size(8, 8)
fn reduce(@builtin(global_invocation_id) id: vec3u) {
  let dstSize = textureDimensions(dst);
  if (id.x >= dstSize.x || id.y >= dstSize.y) {
    return;
  }
  let srcSize = textureDimensions(srcTex);
  var m = 1.0;
  for (var j = 0u; j < span(id.y, dstSize.y, srcSize.y); j++) {
    for (var i = 0u; i < span(id.x, dstSize.x, srcSize.x); i++) {
      let c = min(id.xy * 2u + vec2u(i, j), srcSize - 1u);
      m = min(m, textureLoad(srcTex, c, 0).r);
    }
  }
  textureStore(dst, id.xy, vec4f(m, 0.0, 0.0, 0.0));
}
