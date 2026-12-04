#include "common/frame.wgsl"

// The one lighting function every surface uses (terrain, caves, later objects).
//
//   color = albedo * (sun + sky + bounce + baked local light + dynamic lights + ambient)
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

// By day, sunlight bounced off the lit ground, rocks and trees around also reaches places in shadow (behind a hill,
// under a cliff, the side facing away from the sun): without it they were far too dark. A share of the sun's color,
// full in shadow / facing away, less where the sun shines straight on. Outdoors only (x daylight: none deep in caves)
// and only by day (it fades out with the dusk: gone once the stars are out).
const BOUNCE = 0.15;

struct Lights {
  count: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
  items: array<Light, 8>,
}

@group(0) @binding(1) var<uniform> lights: Lights;

// Horizon map (baked in the world editor, gen/bake/horizon.js): per 2 m texel, the highest terrain angle seen in
// 8 directions (k * 45° from +x toward +z), as 0..1 = 0..90°. Directions 0..3 in horizonA, 4..7 in horizonB.
@group(0) @binding(2) var horizonA: texture_2d<f32>;
@group(0) @binding(3) var horizonB: texture_2d<f32>;
@group(0) @binding(4) var horizonSampler: sampler;

struct Sky {
  sun: f32, // 0..1: is the sun (moon) visible from here, or behind a mountain?
  sky: f32, // 0..1: how much of the sky is open from here (valleys, under cliffs: less)
}

// Terrain shadows: the sun is visible if its elevation is above the horizon angle in its direction (the 2 nearest
// of the 8 directions, blended), with a soft edge of a few degrees.
fn skyAt(world: vec3f) -> Sky {
  var r: Sky;
  r.sun = 1.0;
  r.sky = 1.0;
  if (frame.horizon.y < 0.5) {
    return r;
  }
  let uv = (world.xz / frame.horizon.x + 0.5) / vec2f(textureDimensions(horizonA));
  let a = textureSampleLevel(horizonA, horizonSampler, uv, 0.0);
  let b = textureSampleLevel(horizonB, horizonSampler, uv, 0.0);
  let angles = array<f32, 8>(a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w);
  let d = frame.sunDir.xyz;
  let f = (atan2(d.z, d.x) / 0.7853982 + 8.0) % 8.0;
  let k = u32(floor(f)) % 8u;
  let horizon = mix(angles[k], angles[(k + 1u) % 8u], fract(f)) * 1.5707963; // radians
  let elevation = asin(clamp(d.y, -1.0, 1.0));
  r.sun = smoothstep(-0.05, 0.05, elevation - horizon);
  // open sky: the average of how far down each direction's horizon stays (1 - sin(angle))
  var open = 0.0;
  for (var i = 0u; i < 8u; i++) {
    open += 1.0 - sin(angles[i] * 1.5707963);
  }
  r.sky = open / 8.0;
  return r;
}

// Static lights (torches, campfires) are baked; this makes them flicker: slow and fast waves, different in
// different places (so two fires don't pulse together)
fn flicker(world: vec3f) -> f32 {
  let t = frame.camPos.w;
  let p = dot(world, vec3f(0.31, 0.17, 0.23));
  return 0.86 + 0.08 * sin(t * 7.3 + p) + 0.06 * sin(t * 13.1 + p * 2.3);
}

// 1 at the light, 0 at `range`, smooth on the way (a window times a soft inverse-square)
fn lightFalloff(d: f32, range: f32) -> f32 {
  let x = clamp(1.0 - (d * d) / (range * range), 0.0, 1.0);
  return x * x / (1.0 + 0.02 * d * d);
}

fn shade(albedo: vec3f, n: vec3f, ao: f32, world: vec3f, daylight: f32, baked: vec3f) -> vec3f {
  let open = skyAt(world);
  let sun = frame.sunColor.rgb * max(dot(n, frame.sunDir.xyz), 0.0) * daylight * open.sun;
  let sky = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.5 + 0.5 * n.y) * 0.5 * daylight * ao * (0.35 + 0.65 * open.sky);
  let lit = open.sun * max(dot(n, frame.sunDir.xyz), 0.0);
  let bounce = frame.sunColor.rgb * BOUNCE * (1.0 - 0.6 * lit) * (1.0 - frame.fog.w) * daylight * ao;
  var local = baked * ao * flicker(world);
  for (var i = 0u; i < min(lights.count, MAX_LIGHTS); i++) {
    let l = lights.items[i];
    let toLight = l.posRange.xyz - world;
    let d = length(toLight);
    if (d < l.posRange.w) {
      let ndl = max(dot(n, toLight / max(d, 1e-3)), 0.0);
      local += l.colorIntensity.rgb * l.colorIntensity.w * ndl * lightFalloff(d, l.posRange.w);
    }
  }
  return albedo * (sun + sky + bounce + local + AMBIENT * ao);
}

// Baked light is stored in 8-bit textures/vertices as sqrt(value / 4): more precision in the dark,
// values up to 4 (see gen/lights/bake.js encodeBaked).
fn decodeBaked(v: vec3f) -> vec3f {
  return v * v * 4.0;
}
