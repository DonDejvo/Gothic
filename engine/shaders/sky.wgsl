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

  var color = skyColor(dir); // = the fog's color (common/fog.wgsl)
  let s = max(dot(dir, frame.sunDir.xyz), 0.0);
  // the sun (by night the moon: frame.sunDir/sunColor are the moon then): a disc + glow; the moon's disc is
  // bigger and pale, as it is so much dimmer than the sun
  let night = frame.fog.w;
  let disc = mix(pow(s, 800.0) * 6.0, smoothstep(0.9993, 0.9996, s) * 12.0, night);
  color += frame.sunColor.rgb * disc;
  // glare (looking into the sun by day, frame.sunDir.w): only a wider, warm glow around the sun (the disc itself
  // stays as it is: looking straight at it must not be unpleasant)
  let glare = frame.sunDir.w;
  color += frame.sunColor.rgb * glare * (pow(s, 60.0) * 0.12 + pow(s, 6.0) * 0.1) * GLARE_WARM;
  // stars: random points on a fixed grid of directions, twinkling, only above the horizon and only at night
  if (night > 0.0 && dir.y > 0.0) {
    let g = dir * 220.0;
    let cell = floor(g);
    let h = fract(sin(dot(cell, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
    let center = cell + 0.5 + (vec3f(fract(h * 7.1), fract(h * 13.7), fract(h * 3.3)) - 0.5) * 0.6;
    let d = length(g - center);
    let star = step(0.985, h) * smoothstep(0.18, 0.0, d) * (0.6 + 0.4 * sin(frame.camPos.w * 3.0 + h * 50.0));
    color += vec3f(0.9, 0.92, 1.0) * star * night * smoothstep(0.0, 0.15, dir.y) * 1.5;
  }
  return vec4f(toDisplay(color), 1.0);
}
