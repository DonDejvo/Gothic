#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/objects.wgsl"

// Placed objects. One indirect draw per (model, LOD): instance i of the draw is object
// visible[list.base + i] (the list the cull pass filled).
//
// Vertex layout (gen/models/meshBuilder.js): position, normal, uv, extra = (texture layer, wind 0..255,
// AO 0..255, flags). Three variants of this shader (SHADING, picked per model):
//   0 opaque:    uv-mapped (bark, cut wood), no transparency
//   1 cutout:    uv-mapped + alpha test (tree crowns, plants: card pixels with alpha < 0.5 are dropped)
//   2 triplanar: rocks (texture from three sides, normal-mapped like the cave walls; uv.x = repeats per meter)
// Opaque models are drawn first: the cutout test makes GPUs skip their early depth test.

override SHADING: u32 = 0u;

struct ListInfo {
  base: u32, // first slot of this (model, LOD) list in `visible`
}

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> visible: array<u32>;
@group(1) @binding(2) var<uniform> list: ListInfo;

@group(2) @binding(0) var albedoTex: texture_2d_array<f32>; // rgb = color (sRGB), a = height or (cards) coverage
@group(2) @binding(1) var normalTex: texture_2d_array<f32>; // normal x/y, roughness, AO
@group(2) @binding(2) var texSampler: sampler;

struct VsIn {
  @location(0) position: vec3f,
  @location(1) normal: vec4f,
  @location(2) uv: vec2f,
  @location(3) extra: vec4<u32>,
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) layer: u32,
  @location(4) ao: f32,
  @location(5) local: vec3f, // model-space position * scale (triplanar coordinates, turn with the object)
  @location(6) localNormal: vec3f,
  @location(7) @interpolate(flat) yaw: f32,
  @location(8) @interpolate(flat) flags: u32,
}

// Wind: the whole object leans with slow gusts, the tips flutter faster. weight 0 = never moves.
fn windOffset(world: vec3f, weight: f32, scale: f32) -> vec3f {
  let t = frame.camPos.w;
  let phase = dot(world.xz, vec2f(0.05, 0.07));
  let gust = sin(t * 0.9 + phase) * 0.6 + sin(t * 2.1 + phase * 1.7) * 0.25 + 0.5;
  let flutter = sin(t * 7.0 + dot(world, vec3f(1.3, 1.7, 1.1))) * 0.25;
  let dir = vec3f(0.8, 0.0, 0.6);
  return (dir * gust + vec3f(0.0, flutter, flutter)) * weight * weight * 0.35 * scale;
}

@vertex
fn vs(input: VsIn, @builtin(instance_index) instance: u32) -> VsOut {
  let inst = instances[visible[list.base + instance]];
  var o: VsOut;
  let local = input.position * inst.scale;
  var world = inst.pos + rotateYaw(local, inst.yaw);
  world += windOffset(world, f32(input.extra.y) / 255.0, inst.scale);
  o.world = world;
  o.local = local;
  o.normal = rotateYaw(input.normal.xyz, inst.yaw);
  o.localNormal = input.normal.xyz;
  o.yaw = inst.yaw;
  o.flags = input.extra.w;
  o.uv = input.uv;
  o.layer = input.extra.x;
  o.ao = f32(input.extra.z) / 255.0;
  o.clip = frame.viewProj * vec4f(world, 1.0);
  return o;
}

// normal map texel -> its x/y tilt (z is implied)
fn tilt(t: vec4f) -> vec2f {
  return t.rg * 2.0 - 1.0;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  var n = normalize(input.normal);
  var albedo: vec3f;
  var ao = input.ao;
  if (SHADING == 2u) {
    // triplanar, in model space (turns with the rock); uv.x = texture repeats per meter
    let p = input.local * input.uv.x;
    let nl = normalize(input.localNormal);
    var w = pow(abs(nl), vec3f(4.0));
    w /= w.x + w.y + w.z;
    let L = input.layer;
    let c = textureSample(albedoTex, texSampler, p.zy, L).rgb * w.x + textureSample(albedoTex, texSampler, p.xz, L).rgb * w.y + textureSample(albedoTex, texSampler, p.xy, L).rgb * w.z;
    let nX = textureSample(normalTex, texSampler, p.zy, L);
    let nY = textureSample(normalTex, texSampler, p.xz, L);
    let nZ = textureSample(normalTex, texSampler, p.xy, L);
    let tX = tilt(nX);
    let tY = tilt(nY);
    let tZ = tilt(nZ);
    let detail = vec3f(0.0, tX.y, tX.x) * w.x + vec3f(tY.x, 0.0, tY.y) * w.y + vec3f(tZ.x, tZ.y, 0.0) * w.z;
    n = rotateYaw(normalize(nl + detail), input.yaw);
    ao *= nX.a * w.x + nY.a * w.y + nZ.a * w.z;
    albedo = c;
  } else {
    let a = textureSample(albedoTex, texSampler, input.uv, input.layer);
    let nm = textureSample(normalTex, texSampler, input.uv, input.layer);
    if (SHADING == 1u) {
      // Coverage gets averaged away in the small mip levels, which would make far crowns thin out:
      // push it up the further down the mip chain we are.
      let size = vec2f(textureDimensions(albedoTex));
      let d = max(length(dpdx(input.uv * size)), length(dpdy(input.uv * size)));
      let mip = max(log2(max(d, 1e-6)), 0.0);
      // only card pixels are cut out: in bark and other textures alpha is height, not coverage
      if ((input.flags & 1u) != 0u && a.a * (1.0 + 0.35 * mip) < 0.5) {
        discard;
      }
    }
    albedo = a.rgb;
    ao *= nm.a;
  }
  albedo = pow(albedo, vec3f(2.2)); // sRGB -> linear
  var color = shade(albedo, n, ao, input.world, 1.0, vec3f(0.0));
  color = applyFog(color, input.world);
  return vec4f(toDisplay(color), 1.0);
}
