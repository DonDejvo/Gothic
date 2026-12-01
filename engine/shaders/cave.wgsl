#include "common/frame.wgsl"
#include "common/noise.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"

// Cave meshes (world-space positions, normals pointing into the air).
//
// Textures come from the terrain above, with the terrain's own rules:
//  - the region textures: stored per vertex at generation time = the terrain textures of the AREA
//    above (paths/rivers don't count underground), using each type's `underground` textures
//    (grass -> dirt); projected from the top (floors);
//  - the slope rule: surfaces steeper than the terrain's slope limit (walls, ceilings) fade into the
//    slope texture, projected from all three directions ("triplanar") so nothing stretches.
// Normal maps are applied the same way (top projection for the region, triplanar for the slope).
// Lighting: the shared shade() (common/lighting.wgsl); daylight fades with depth below the surface,
// baked light of static lights comes from the vertices.

@group(1) @binding(0) var heightTex: texture_2d<f32>;
@group(1) @binding(1) var albedoTex: texture_2d_array<f32>;
@group(1) @binding(2) var surfaceSampler: sampler;
@group(1) @binding(3) var<uniform> cave: CaveInfo;
@group(1) @binding(4) var normalTex: texture_2d_array<f32>;

struct CaveInfo {
  tileMeters: f32,   // one texture repeat covers this many meters
  pad: f32,
  slopeFrom: f32,    // degrees: slope texture starts here...
  slopeTo: f32,      // ...and fully covers from here
  slopeLayer: u32,   // texture layer of the slope texture
  pad0: u32,
  pad1: u32,
  pad2: u32,
}

struct VsIn {
  @location(0) position: vec3f,
  @location(1) normal: vec4f,
  @location(2) layers: vec4<u32>, // texture layer A, layer B, weight of B (0..255)
  @location(3) baked: vec4f,      // baked light, sqrt-encoded
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  // whole numbers can't be blended across a triangle: each triangle takes them from its first vertex
  @location(2) @interpolate(flat) layers: vec2<u32>,
  @location(3) weightB: f32,
  @location(4) baked: vec3f,
}

@vertex
fn vs(input: VsIn) -> VsOut {
  var o: VsOut;
  o.world = input.position;
  o.normal = input.normal.xyz;
  o.layers = input.layers.xy;
  o.weightB = f32(input.layers.z) / 255.0;
  o.baked = decodeBaked(input.baked.rgb);
  o.clip = frame.viewProj * vec4f(input.position, 1.0);
  return o;
}

fn groundAt(xz: vec2f) -> f32 {
  let maxT = vec2<i32>(textureDimensions(heightTex)) - vec2<i32>(1);
  return textureLoad(heightTex, clamp(vec2<i32>(round(xz)), vec2<i32>(0), maxT), 0).r;
}

// normal map texel -> its x/y tilt (z is implied)
fn tilt(t: vec4f) -> vec2f {
  return t.rg * 2.0 - 1.0;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let n = normalize(input.normal);
  let xz = input.world.xz;
  let p = input.world / cave.tileMeters;

  // ---- region textures (top projection)
  let la = min(input.layers.x, 31u);
  let lb = min(input.layers.y, 31u);
  let region = mix(textureSample(albedoTex, surfaceSampler, p.xz, la).rgb, textureSample(albedoTex, surfaceSampler, p.xz, lb).rgb, input.weightB);
  let regionN = mix(textureSample(normalTex, surfaceSampler, p.xz, la), textureSample(normalTex, surfaceSampler, p.xz, lb), input.weightB);

  // ---- slope texture from three directions, weighted by how much each projection faces the surface
  var w = pow(abs(n), vec3f(4.0));
  w /= w.x + w.y + w.z;
  let sl = cave.slopeLayer;
  let slopeTex = textureSample(albedoTex, surfaceSampler, p.zy, sl).rgb * w.x +
                 textureSample(albedoTex, surfaceSampler, p.xz, sl).rgb * w.y +
                 textureSample(albedoTex, surfaceSampler, p.xy, sl).rgb * w.z;
  let nX = textureSample(normalTex, surfaceSampler, p.zy, sl);
  let nY = textureSample(normalTex, surfaceSampler, p.xz, sl);
  let nZ = textureSample(normalTex, surfaceSampler, p.xy, sl);

  // same slope rule as the terrain: 0 degrees = flat floor, 90 = wall, 180 = ceiling
  let slopeDeg = degrees(acos(clamp(n.y, -1.0, 1.0)));
  let steep = smoothstep(cave.slopeFrom, cave.slopeTo, slopeDeg);
  var albedo = pow(mix(region, slopeTex, steep), vec3f(2.2)); // sRGB-encoded -> linear
  albedo *= 0.8 + 0.2 * fbm(xz * 0.2);

  // ---- normal mapping: each projection's tilt is added along the two world axes it spans
  // (x projection: texture u = z, v = y; y projection: u = x, v = z; z projection: u = x, v = y)
  let tX = tilt(nX);
  let tY = tilt(nY);
  let tZ = tilt(nZ);
  let tR = tilt(regionN);
  let slopeDetail = vec3f(0.0, tX.y, tX.x) * w.x + vec3f(tY.x, 0.0, tY.y) * w.y + vec3f(tZ.x, tZ.y, 0.0) * w.z;
  let regionDetail = vec3f(tR.x, 0.0, tR.y);
  let nw = normalize(n + mix(regionDetail, slopeDetail, steep));
  let ao = mix(regionN.a, nX.a * w.x + nY.a * w.y + nZ.a * w.z, steep);

  // how far below the surface we are: daylight fades within a few meters of the entrance
  let depth = max(groundAt(xz) - input.world.y, 0.0);
  let daylight = exp(-depth / 3.0);

  var color = shade(albedo, nw, ao, input.world, daylight, input.baked);
  color = mix(color, applyFog(color, input.world), daylight);
  return vec4f(toDisplay(color), 1.0);
}
