#include "common/frame.wgsl"

// The one lighting function every surface uses (terrain, caves, later objects).
//
//   color = albedo * (sun + sky + baked local light + dynamic lights + ambient)
//
// daylight: 1 outdoors, falling toward 0 underground (how much sun/sky reaches this point).
// baked:    local light from static lights, computed in the world editor (light map / vertices).
// Dynamic lights (e.g. the player's torch) are evaluated here every frame, without shadows.
//
// The falloff must match gen/lights/bake.js (lightFalloff), so a baked light and the same light
// done dynamically look alike.

struct Light {
  posRange: vec4f,       // xyz = position, w = range in meters (no light beyond it)
  colorIntensity: vec4f, // rgb = color (linear), w = intensity
}

const MAX_LIGHTS = 8u;

// Light that is always there, even deep underground (light bounced around from everywhere, which we
// don't simulate yet). Without it unlit caves are pitch black.
const AMBIENT = vec3f(0.07, 0.065, 0.06);

struct Lights {
  count: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
  items: array<Light, 8>,
}

@group(0) @binding(1) var<uniform> lights: Lights;

// 1 at the light, 0 at `range`, smooth on the way (a window times a soft inverse-square)
fn lightFalloff(d: f32, range: f32) -> f32 {
  let x = clamp(1.0 - (d * d) / (range * range), 0.0, 1.0);
  return x * x / (1.0 + 0.02 * d * d);
}

fn shade(albedo: vec3f, n: vec3f, ao: f32, world: vec3f, daylight: f32, baked: vec3f) -> vec3f {
  let sun = frame.sunColor.rgb * max(dot(n, frame.sunDir.xyz), 0.0) * daylight;
  let sky = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.5 + 0.5 * n.y) * 0.5 * daylight * ao;
  var local = baked * ao;
  for (var i = 0u; i < min(lights.count, MAX_LIGHTS); i++) {
    let l = lights.items[i];
    let toLight = l.posRange.xyz - world;
    let d = length(toLight);
    if (d < l.posRange.w) {
      let ndl = max(dot(n, toLight / max(d, 1e-3)), 0.0);
      local += l.colorIntensity.rgb * l.colorIntensity.w * ndl * lightFalloff(d, l.posRange.w);
    }
  }
  return albedo * (sun + sky + local + AMBIENT * ao);
}

// Baked light is stored in 8-bit textures/vertices as sqrt(value / 4): more precision in the dark,
// values up to 4 (see gen/lights/bake.js encodeBaked).
fn decodeBaked(v: vec3f) -> vec3f {
  return v * v * 4.0;
}
