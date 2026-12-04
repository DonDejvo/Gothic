#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"

// Lakes and rivers: ONE mesh (gen/water/water.js), drawn after everything opaque and the sky, blended over
// them (writes depth, so a nearer water surface hides a farther one, see waterPass.js). Cheap on purpose (phones): no extra render pass, no copy of the picture.
//
// What a pixel shows, from the bottom up:
//   1. the ground under the water (already drawn), seen through the water body. How much of it shows
//      depends on how much water the view ray crosses: depth (water height - ground height, from the
//      heightmap texture) / how steeply we look down. Shallow = clear, deep = murky green-brown.
//   2. reflection of the sky (+ sun glint), weighted by Fresnel: looking straight down you see INTO the
//      water (2% reflection), looking flat across it the water is a mirror (100%).
//      From below (diving camera): the sky only through a round window straight up, elsewhere murky water.
//      Schlick's approximation: F = 0.02 + 0.98 * (1 - cos(angle between normal and view))^5.
//   3. foam on top (opaque): waterfalls, fast water, shores.
// The surface normal is the mesh's own (flat lakes, tilted waterfalls) bent by ripple normal maps from the
// texture lab (generator "water"), moving with the flow. Rough = stronger bending: rivers by speed,
// waterfalls a lot, lakes by their `waves` setting. Waves are lighting only, the surface stays flat.

@group(1) @binding(0) var heights: texture_2d<u32>;        // terrain heightmap, r16uint steps, 1 texel per meter
@group(1) @binding(1) var detailA: texture_2d_array<f32>;  // rgb = foam color (sRGB)
@group(1) @binding(2) var detailB: texture_2d_array<f32>;  // xy = ripple normal, z = foam pattern 0..1
@group(1) @binding(3) var samp: sampler;

const TILE = 6.0;                                // meters per ripple texture repeat
const BODY_COLOR = vec3f(0.06, 0.11, 0.075);     // light scattered back by the water itself (murky green)
const ABSORB = 0.9;                              // per meter of water crossed: 1 m -> 60% hidden
const FLOW_PERIOD = 1.6;                         // seconds, see flowSample

struct VsIn {
  @location(0) pos: vec3f,
  @location(1) uv: vec2f,     // meters; lakes: world x, z; rivers: across, along the flow
  @location(2) speed: f32,    // texture meters/s along +v
  @location(3) params: vec4f, // foam, waves, river (1) / lake (0), fall (1 = falling sheet)
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) uv: vec2f,
  @location(2) speed: f32,
  @location(3) params: vec4f,
}

@vertex
fn vs(v: VsIn) -> VsOut {
  var o: VsOut;
  o.clip = frame.viewProj * vec4f(v.pos, 1.0);
  o.world = v.pos;
  o.uv = v.uv;
  o.speed = v.speed;
  o.params = v.params;
  return o;
}

// ground height at (x, z): bilinear between the 4 heightmap texels around it
fn groundAt(xz: vec2f) -> f32 {
  let dims = vec2f(textureDimensions(heights));
  let p = clamp(xz, vec2f(0.0), dims - 1.001);
  let i = vec2u(floor(p));
  let f = p - floor(p);
  let a = heightValue(textureLoad(heights, i, 0).r);
  let b = heightValue(textureLoad(heights, i + vec2u(1u, 0u), 0).r);
  let c = heightValue(textureLoad(heights, i + vec2u(0u, 1u), 0).r);
  let d = heightValue(textureLoad(heights, i + vec2u(1u, 1u), 0).r);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn ripple(uv: vec2f) -> vec2f {
  return textureSample(detailB, samp, uv, 0).xy * 2.0 - 1.0;
}

// A texture that moves with the water. Scrolling by `speed * time` directly would stretch the pattern
// more and more wherever the speed changes (top of a waterfall). Instead: two copies, each scrolled for at
// most one period and then restarted, cross-faded so the restart of one is hidden while the other is fully
// visible. `drift` = extra offset (lakes: slow wind drift; speed 0 there). Returns (ripple xy, foam pattern).
// (Called the same way for every pixel: texture sampling must not depend on an if per pixel.)
fn flowSample(uv: vec2f, drift: vec2f, speed: f32, scale: f32) -> vec3f {
  let t = frame.camPos.w / FLOW_PERIOD;
  let p0 = fract(t);
  let p1 = fract(t + 0.5);
  let w = abs(p0 - 0.5) * 2.0; // weight of copy 1: 1 when copy 0 restarts
  let s0 = textureSample(detailB, samp, (uv - vec2f(0.0, speed * p0 * FLOW_PERIOD)) / scale + drift, 0).xyz;
  let s1 = textureSample(detailB, samp, (uv - vec2f(0.0, speed * p1 * FLOW_PERIOD)) / scale + drift + vec2f(0.5 * step(0.001, speed), 0.0), 0).xyz; // still water: both copies equal, no pulsing
  let s = mix(s0, s1, w);
  return vec3f(s.xy * 2.0 - 1.0, s.z);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let foamV = in.params.x;
  let waves = in.params.y;
  let isRiver = in.params.z > 0.5;
  let fall = in.params.w;       // 1 = falling sheet (waterfall)
  let time = frame.camPos.w;

  // surface normal of the mesh: lakes are flat; rivers tilt on waterfalls (taken from the triangle itself).
  // Gentle river slopes count as flat: per-triangle normals there differ a little from segment to segment,
  // which shows as bands across the river in the reflection.
  let faceRaw = normalize(cross(dpdy(in.world), dpdx(in.world)));
  let face = select(faceRaw, -faceRaw, faceRaw.y < 0.0);
  let tilt = smoothstep(0.03, 0.15, 1.0 - face.y); // 0 below ~15° slope, 1 above ~30°
  let n0 = select(vec3f(0.0, 1.0, 0.0), normalize(mix(vec3f(0.0, 1.0, 0.0), face, tilt)), isRiver);

  // Ripples (+ foam pattern), moving with the water.
  //   Rivers: along the flow (the mesh's v; on falls the pattern is already stretched into streaks there).
  //   Lakes: wind-driven, three layers moving in different directions, faster and stronger with `waves`
  //   (in m/s: small ripples 0.25..1.45, crossing ripples 0.2..1.1, big swell 0.6..3.1).
  let lake = select(1.0, 0.0, isRiver);
  let driftA = vec2f(1.0, 0.35) * time * (0.25 + 1.2 * waves) / TILE * lake;
  let driftB = vec2f(-0.45, 0.9) * time * (0.2 + 0.9 * waves) / (TILE * 0.45) * lake;
  let driftS = vec2f(0.8, 0.55) * time * (0.6 + 2.5 * waves) / (TILE * 6.0) * lake;
  let a = flowSample(in.uv, driftA, in.speed, TILE);
  let b = flowSample(in.uv * vec2f(1.0, 0.8) + vec2f(1.3, 0.0), driftB, in.speed * 0.8 * 1.3, TILE * 0.45);
  let swell = ripple(in.uv / (TILE * 6.0) + driftS); // big waves (lakes with `waves`)
  let bend = a.xy + b.xy + swell * 2.0 * waves;
  let pattern = mix(a.z, b.z, 0.5);
  let rough = select(0.12 + 0.6 * waves, 0.3 + 0.35 * clamp(in.speed / 3.0, 0.0, 1.0) + 0.9 * max(foamV, fall), isRiver);
  let n = normalize(n0 + vec3f(bend.x, 0.0, bend.y) * rough);

  let toCam = frame.camPos.xyz - in.world;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  let cosV = clamp(abs(dot(n, v)), 0.0, 1.0);
  let fresnel = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);

  // reflection: the sky in the mirrored direction (same gradient as sky.wgsl) + the sun's glint
  let r = reflect(-v, n);
  var refl = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, pow(clamp(abs(r.y), 0.0, 1.0), 0.6));
  let shine = mix(600.0, 60.0, clamp(rough, 0.0, 1.0));
  refl += frame.sunColor.rgb * pow(max(dot(r, frame.sunDir.xyz), 0.0), shine) * (shine / 60.0);

  // water body: how much of the ground below is hidden
  let depth = max(in.world.y - groundAt(in.world.xz), 0.0);
  let path = depth / max(abs(v.y), 0.2);
  let body = 1.0 - exp(-path * ABSORB);
  let light = frame.sunColor.rgb * max(frame.sunDir.y, 0.0) * 0.6 + mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.5) * 0.6;
  let bodyColor = BODY_COLOR * light;

  // premultiplied: what this pixel adds, and how much of the picture behind it stays
  var color = bodyColor * body * (1.0 - fresnel) + refl * fresnel;
  var alpha = 1.0 - (1.0 - body) * (1.0 - fresnel);

  // Seen from BELOW (camera under this surface): looking up steeply you see the sky through a bright round
  // "window" (light bends into the water, ~48° around straight up); flatter than that the surface is a mirror
  // reflecting the water below (total internal reflection), so it looks like the murky water itself.
  // Only when the camera really is under water (frame.water.x, CPU lookup): a river surface uphill is higher than
  // the eye too, and was drawn as opaque murky water when looked at from a low angle.
  let below = frame.water.x > 0.5 && frame.camPos.y < in.world.y;
  let up = -v.y + bend.x * 0.06 * rough; // how steeply we look up at this point, wobbled by the ripples
  let window = smoothstep(0.6, 0.75, up);
  let skyThrough = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.6) * 0.8 + frame.sunColor.rgb * pow(max(dot(-v, frame.sunDir.xyz), 0.0), 40.0);
  let belowAlpha = mix(1.0, 0.6, window);
  color = select(color, mix(underwaterColor() * 1.8, skyThrough, window) * belowAlpha, below);
  alpha = select(alpha, belowAlpha, below);

  // waterfalls: an opaque falling sheet, not see-through
  let sheet = clamp(fall * 1.5, 0.0, 1.0);
  color += bodyColor * 1.6 * (max(alpha, sheet) - alpha);
  alpha = max(alpha, sheet);

  // foam: the pattern grows over the surface as the amount rises (threshold 1 = none, 0 = all)
  let shore = (1.0 - smoothstep(0.05, 0.6, depth)) * select(0.15 + 0.35 * waves, 0.45, isRiver);
  let amount = clamp(foamV * 0.75 + shore + select(0.0, 0.12 * clamp(in.speed / 3.0, 0.0, 1.0), isRiver), 0.0, 1.0);
  let foam = smoothstep(1.0 - amount, 1.0 - amount + 0.2, pattern) * step(0.001, amount);
  let foamAlbedo = pow(textureSample(detailA, samp, in.uv / TILE, 0).rgb, vec3f(2.2));
  // foam is bright and lets light through: lit from the sun side even where it faces away
  let foamLight = frame.sunColor.rgb * (0.35 + 0.65 * max(dot(n, frame.sunDir.xyz), 0.0)) + mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.5) * 0.8;
  color = mix(color, foamAlbedo * foamLight, foam);
  alpha = mix(alpha, 1.0, foam);

  // soft shoreline: fade out where the water gets very thin (else a hard line where it meets the ground)
  let edge = select(smoothstep(0.0, 0.12, depth), 1.0, sheet > 0.5 || below);
  color *= edge;
  alpha *= edge;

  // fog on what the water adds (the picture behind it was fogged when it was drawn); under water: water fog
  let straight = applyFog(color / max(alpha, 1e-4), in.world);
  return vec4f(toDisplay(straight) * alpha, alpha);
}
