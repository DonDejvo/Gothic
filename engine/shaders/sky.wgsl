#include "common/frame.wgsl"
#include "common/color.wgsl"
#include "common/fog.wgsl"

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) ndc: vec2f,
}

// One triangle bigger than the screen: (-1,-1), (3,-1), (-1,3). No vertex buffer needed.
// Depth 0 = the far end with reversed depth, and the pipeline only passes where the depth
// buffer still holds its cleared value 0, so sky pixels behind terrain are never shaded.
@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VsOut;
  o.clip = vec4f(p, 0.0, 1.0);
  o.ndc = p;
  return o;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  if (frame.water.x > 0.5) {
    return vec4f(toDisplay(underwaterColor()), 1.0); // under water: the far end is just water
  }
  // view ray through this pixel, built from the camera axes
  let dir = normalize(
    frame.camForward.xyz +
    input.ndc.x * frame.camRight.w * frame.camRight.xyz +
    input.ndc.y * frame.camUp.w * frame.camUp.xyz
  );

  var color = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, pow(max(dir.y, 0.0), 0.6));
  if (dir.y < 0.0) {
    color = frame.skyHorizon.rgb * 0.9;
  }
  let s = max(dot(dir, frame.sunDir.xyz), 0.0);
  color += frame.sunColor.rgb * (pow(s, 800.0) * 6.0 + pow(s, 12.0) * 0.12);
  return vec4f(toDisplay(color), 1.0);
}
