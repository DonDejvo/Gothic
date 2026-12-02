#include "common/frame.wgsl"
#include "common/noise.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"

// Heights in meters, one texel per meter. Read with textureLoad (exact texel, no filtering).
@group(1) @binding(0) var heightTex: texture_2d<f32>;
// Splat map, one texel per 2 m: x = texture layer A, y = layer B, z = weight of B (0..255), w = cave hole (ignored for now).
@group(1) @binding(1) var splatTex: texture_2d<u32>;
// One layer per terrain texture (same index as in the splat map).
@group(1) @binding(2) var albedoTex: texture_2d_array<f32>; // rgb = color (sRGB-encoded), a = height
@group(1) @binding(3) var normalTex: texture_2d_array<f32>; // rg = normal along +x/+z, b = roughness, a = AO
@group(1) @binding(4) var surfaceSampler: sampler;
@group(1) @binding(5) var<uniform> surface: Surface;

struct Surface {
  tileMeters: f32,    // one texture repeat covers this many meters
  splatSpacing: f32,  // meters between splat texels
  pad0: f32,
  pad1: f32,
  colors: array<vec4f, 32>, // fallback / debug color of each layer (sRGB)
}

// Cave entrances: 1 texel per meter, 1 = hole (filtered, so hole edges are smooth).
@group(1) @binding(6) var holeMask: texture_2d<f32>;
// Baked light from static lights (world editor), 2 m per texel, sqrt-encoded (see decodeBaked).
@group(1) @binding(7) var bakedLight: texture_2d<f32>;

// true only for the pipeline that draws the few squares containing a cave entrance: a shader that
// may "discard" pixels keeps the GPU from rejecting hidden pixels early, so the rest of the terrain
// uses the variant without it.
override HOLES: bool = false;

const CELLS: i32 = 32; // grid cells per square side

struct VsIn {
  @location(0) grid: vec2<i32>, // grid coordinate 0..32
  // Per instance (one selected quadtree square): corner x, corner z, size, and packed info:
  // bits 0-2 level, then 3 bits each for the west, east, north, south side: how many levels coarser
  // the neighbor across that side is (engine/world/quadtree.js markCoarserNeighbors).
  @location(1) square: vec4f,
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) gridPos: vec2f,
  @location(2) @interpolate(flat) level: f32,
  @location(3) hole: f32, // 1 at a vertex standing in a cave hole; > 0 anywhere in a triangle touching one
}

fn heightAt(t: vec2<i32>) -> f32 {
  let maxT = vec2<i32>(textureDimensions(heightTex)) - vec2<i32>(1);
  return textureLoad(heightTex, clamp(t, vec2<i32>(0), maxT), 0).r;
}

// Cracks: on a side that touches a coarser neighbor (its vertices are 2^diff of ours apart), each vertex
// in between two of the neighbor's vertices is moved onto the previous one. The triangles touching it
// become zero-sized (free to draw) and both squares end up with exactly the same edge vertices, computed
// the same way: watertight. (Putting the vertex ON the neighbor's edge line instead leaves a "T-junction",
// where rounding can drop single pixels: visible as blue sky dots in the Hi-Z debug view.)
fn snapAlong(t: i32, diff: u32) -> i32 {
  let step = 1 << diff;
  return t - t % step;
}

@vertex
fn vs(input: VsIn) -> VsOut {
  var c = input.grid;
  let info = u32(input.square.w);
  let west = (info >> 3u) & 7u;
  let east = (info >> 6u) & 7u;
  let north = (info >> 9u) & 7u;
  let south = (info >> 12u) & 7u;
  // (corners have even indices along both sides, so they never move)
  if (c.x == 0 && west > 0u) {
    c.y = snapAlong(c.y, west);
  } else if (c.x == CELLS && east > 0u) {
    c.y = snapAlong(c.y, east);
  } else if (c.y == 0 && north > 0u) {
    c.x = snapAlong(c.x, north);
  } else if (c.y == CELLS && south > 0u) {
    c.x = snapAlong(c.x, south);
  }
  let cellSize = input.square.z / f32(CELLS);
  let xz = input.square.xy + vec2f(c) * cellSize;

  // squares are powers of two in size, so every vertex lands exactly on a texel
  let h = heightAt(vec2<i32>(round(xz)));

  var o: VsOut;
  o.world = vec3f(xz.x, h, xz.y);
  o.clip = frame.viewProj * vec4f(o.world, 1.0);
  o.gridPos = vec2f(c);
  o.level = f32(info & 7u);
  o.hole = 0.0;
  if (HOLES) {
    let t = clamp(vec2<i32>(round(xz)), vec2<i32>(0), vec2<i32>(textureDimensions(holeMask)) - vec2<i32>(1));
    o.hole = select(0.0, 1.0, textureLoad(holeMask, t, 0).r > 0.5);
  }
  return o;
}

// Slope (dh/dx, dh/dz) from the 4 height samples around this point, at full 1 m detail no matter
// how coarse the square's mesh is, so lighting doesn't change when a square switches level.
fn terrainSlope(xz: vec2f) -> vec2f {
  let base = floor(xz);
  let f = xz - base;
  let t = vec2<i32>(base);
  let h00 = heightAt(t);
  let h10 = heightAt(t + vec2<i32>(1, 0));
  let h01 = heightAt(t + vec2<i32>(0, 1));
  let h11 = heightAt(t + vec2<i32>(1, 1));
  return vec2f(mix(h10 - h00, h11 - h01, f.y), mix(h01 - h00, h11 - h10, f.x));
}

fn levelColor(level: f32) -> vec3f {
  return 0.5 + 0.5 * cos(6.2831 * (level / 7.0 + vec3f(0.0, 0.33, 0.67)));
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let xz = input.world.xz;

  // grid lines (fwidth and textureSample need "uniform control flow": they run before any branch)
  let gw = max(fwidth(input.gridPos), vec2f(1e-4));
  let gd = abs(fract(input.gridPos - 0.5) - 0.5) / gw;
  let gridLine = 1.0 - clamp(min(gd.x, gd.y), 0.0, 1.0);

  let slope = terrainSlope(xz);
  let n = normalize(vec3f(-slope.x, 1.0, -slope.y));

  // Splat: the nearest 2 m texel, but looked up at a position wobbled by noise, so borders between
  // textures look organic instead of following the 2 m grid. Only 2 textures per pixel (cheap on phones).
  // two scales of wobble: a coarse one bends the borders, a fine one frays them
  let wobble = vec2f(valueNoise(xz * 0.21), valueNoise(xz * 0.21 + 19.1)) - 0.5 +
               (vec2f(valueNoise(xz * 0.9 + 7.7), valueNoise(xz * 0.9 + 3.3)) - 0.5) * 0.5;
  let splatMax = vec2<i32>(textureDimensions(splatTex)) - vec2<i32>(1);
  let st = clamp(vec2<i32>(round(xz / surface.splatSpacing + wobble * 1.6)), vec2<i32>(0), splatMax);
  let s = textureLoad(splatTex, st, 0);
  let layerA = min(s.x, 31u);
  let layerB = min(s.y, 31u);
  let wB = f32(s.z) / 255.0;

  let uv = xz / surface.tileMeters;
  let albA = textureSample(albedoTex, surfaceSampler, uv, layerA);
  let albB = textureSample(albedoTex, surfaceSampler, uv, layerB);
  let nrmA = textureSample(normalTex, surfaceSampler, uv, layerA);
  let nrmB = textureSample(normalTex, surfaceSampler, uv, layerB);

  // Height-based blend: where both textures mix, the one whose surface is locally higher (stones,
  // grass blades) shows on top first, instead of a flat cross-fade. With wB = 0 it's always pure A.
  let t = clamp((wB - 0.5) * 4.0 + (albB.a - albA.a) * 1.5 + 0.5, 0.0, 1.0);
  var albedo = pow(mix(albA.rgb, albB.rgb, t), vec3f(2.2)); // stored sRGB-encoded -> linear
  let nrm = mix(nrmA, nrmB, t);

  // Normal map: texture x/y lie along world +x/+z; tilt them onto the terrain slope.
  let nxy = nrm.rg * 2.0 - 1.0;
  let tangentX = normalize(vec3f(1.0, slope.x, 0.0));
  let tangentZ = normalize(vec3f(0.0, slope.y, 1.0));
  var nw = normalize(tangentX * nxy.x + tangentZ * nxy.y + n * sqrt(max(1.0 - dot(nxy, nxy), 0.0)));
  var ao = nrm.a;

  // large, slow brightness variation hides the texture repeating every few meters
  albedo *= 0.85 + 0.3 * fbm(xz * 0.015);

  if (frame.debug.z > 0.5) {
    // debug: region colors only (what you also get for a missing texture)
    albedo = pow(mix(surface.colors[layerA].rgb, surface.colors[layerB].rgb, t), vec3f(2.2));
    nw = n;
    ao = 1.0;
  }

  // light map texel i sits at x = 2 i (same grid as the splat map); filtered, so it's smooth
  let bakedUv = (xz / surface.splatSpacing + 0.5) / vec2f(textureDimensions(bakedLight));
  let baked = decodeBaked(textureSampleLevel(bakedLight, surfaceSampler, bakedUv, 0.0).rgb);
  var color = shade(albedo, nw, ao, input.world, 1.0, baked);

  if (frame.debug.x > 0.5) {
    color = mix(color, levelColor(input.level) * 0.6, 0.5);
  }
  if (frame.debug.y > 0.5) {
    color = mix(color, vec3f(0.0), gridLine * 0.6);
  }

  if (HOLES) {
    // Whole triangles that touch a hole vertex are dropped (hole > 0 inside them). Cutting by the mask per
    // pixel instead left steep slivers of terrain hanging over mouths in cliff faces (a triangle from a
    // high rim point down into the hole is half outside the mask). The per-pixel test stays for coarse squares
    // (2 m+ cells: their vertices can miss a small hole).
    let uv = (xz + 0.5) / vec2f(textureDimensions(holeMask));
    if (input.hole > 1e-4 || textureSampleLevel(holeMask, surfaceSampler, uv, 0.0).r > 0.5) {
      discard; // the cave mesh below shows through
    }
  }

  return vec4f(toDisplay(applyFog(color, input.world)), 1.0);
}
