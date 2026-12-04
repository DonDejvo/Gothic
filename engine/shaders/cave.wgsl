#include "common/frame.wgsl"
#include "common/noise.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/terrainGround.wgsl"

// Caves (engine/render/cavePass.js): one mesh for all caves, drawn in clusters of 64 triangles. Each instance =
// one visible cluster (from the cull pass, caveCull.wgsl); the vertex shader reads its vertex itself.
//
// Vertex (24 bytes = 6 u32): position (3 floats), normal (snorm8 x 3), layers (texture A, texture B, weight of B,
// rim weight), baked light (sqrt-encoded rgb).
//
// Opening: vertices with a rim weight (the strip of terrain kept around an opening and the start of the bend into
// the cave) are moved by rimWeight x (terrain height as DRAWN right now - full-detail height), so the edge lies on
// the terrain at whatever detail level its square is drawn. There they also take the terrain's look (same textures,
// normal, light map), so where cave and terrain overlap you can't tell them apart.
//
// Textures elsewhere come from the terrain above, with the terrain's own rules:
//  - the region textures stored per vertex = the textures of the AREA above, with each type's `underground`
//    textures (grass -> dirt); projected from the top (floors);
//  - the slope rule: surfaces steeper than the terrain's slope limit (walls, ceilings) fade into the slope texture,
//    projected from all three directions ("triplanar") so nothing stretches.
// Lighting: the shared shade(); daylight fades with depth below the surface.

@group(2) @binding(0) var<storage, read> vertices: array<u32>;
@group(2) @binding(1) var<storage, read> indices: array<u32>;
@group(2) @binding(2) var<storage, read> list: array<u32>;      // visible clusters (this draw's list)
@group(2) @binding(3) var<storage, read> tileSquares: array<vec4f>; // per hole tile: the terrain square drawn there (size 0 = none)
@group(2) @binding(4) var<uniform> cave: CaveInfo;

struct CaveInfo {
  slopeFrom: f32,    // degrees: slope texture starts here...
  slopeTo: f32,      // ...and fully covers from here
  slopeLayer: u32,   // texture layer of the slope texture
  pad: u32,
}

const CLUSTER_VERTICES = 192u; // 64 triangles

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  // whole numbers can't be blended across a triangle: each triangle takes them from its first vertex
  @location(2) @interpolate(flat) layers: vec2<u32>,
  @location(3) weightB: f32,
  @location(4) baked: vec3f,
  @location(5) rim: f32,
  // debug grid: (1,0,0), (0,1,0), (0,0,1) at the triangle's 3 corners; one component is 0 along each edge
  @location(6) bary: vec3f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VsOut {
  let cluster = list[ii];
  let v = indices[cluster * CLUSTER_VERTICES + vi] * 6u;
  var p = vec3f(bitcast<f32>(vertices[v]), bitcast<f32>(vertices[v + 1u]), bitcast<f32>(vertices[v + 2u]));
  let n = unpack4x8snorm(vertices[v + 3u]).xyz;
  let layers = vertices[v + 4u];
  let rim = f32(layers >> 24u) / 255.0;
  if (rim > 0.0) {
    let page = holePage(p.xz);
    if (page != 0u) {
      let sq = tileSquares[page - 1u];
      if (sq.z > 0.0) {
        p.y += rim * (drawnHeight(sq, p.xz) - heightTriangle(p.xz));
      }
    }
  }
  var o: VsOut;
  o.world = p;
  o.normal = n;
  o.layers = vec2<u32>(layers & 255u, (layers >> 8u) & 255u);
  o.weightB = f32((layers >> 16u) & 255u) / 255.0;
  o.baked = decodeBaked(unpack4x8unorm(vertices[v + 5u]).rgb);
  o.rim = rim;
  // each triangle = 3 consecutive vertex runs (no index buffer): vi % 3 is the corner
  let corner = vi % 3u;
  o.bary = vec3f(f32(corner == 0u), f32(corner == 1u), f32(corner == 2u));
  o.clip = frame.viewProj * vec4f(p, 1.0);
  return o;
}

fn groundAt(xz: vec2f) -> f32 {
  return heightAt(vec2<i32>(round(xz)));
}

// normal map texel -> its x/y tilt (z is implied)
fn tilt(t: vec4f) -> vec2f {
  return t.rg * 2.0 - 1.0;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let n = normalize(input.normal);
  let xz = input.world.xz;
  let p = input.world / surface.tileMeters;
  // derivatives for the terrain look (taken here, in uniform control flow; used inside the branch below)
  let uvDx = dpdx(p.xz);
  let uvDy = dpdy(p.xz);
  // debug grid: triangle edges ~1 pixel wide (fwidth = how much bary changes per pixel)
  let bw = max(fwidth(input.bary), vec3f(1e-4));
  let be = input.bary / bw;
  let edgeLine = 1.0 - clamp(min(be.x, min(be.y, be.z)), 0.0, 1.0);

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
  var nw = normalize(n + mix(regionDetail, slopeDetail, steep));
  var ao = mix(regionN.a, nX.a * w.x + nY.a * w.y + nZ.a * w.z, steep);
  if (frame.debug.z > 0.5) {
    // debug: region colors only
    albedo = pow(mix(surface.colors[la].rgb, surface.colors[lb].rgb, input.weightB), vec3f(2.2));
    nw = n;
    ao = 1.0;
  }

  // how far below the surface we are: daylight fades within a few meters of the opening
  let depth = max(groundAt(xz) - input.world.y, 0.0);
  var daylight = exp(-depth / 3.0);
  var baked = input.baked;

  // ---- at the opening: the terrain's own look (the strip under the terrain's hole edge must match it exactly)
  if (input.rim > 0.001) {
    let g = groundLook(xz, uvDx, uvDy);
    let r = smoothstep(0.0, 1.0, input.rim);
    albedo = mix(albedo, g.albedo, r);
    nw = normalize(mix(nw, g.normal, r));
    ao = mix(ao, g.ao, r);
    daylight = mix(daylight, 1.0, r);
    baked = mix(baked, bakedAt(xz), r);
  }

  var color = shade(albedo, nw, ao, input.world, daylight, baked);
  // fog only where daylight reaches (deep inside: none), but always toward the render distance
  color = mix(color, applyFog(color, input.world), max(daylight, renderEdge(length(input.world - frame.camPos.xyz))));
  if (frame.debug.y > 0.5) {
    color = withGrid(color, edgeLine);
  }
  return vec4f(toDisplay(color), 1.0);
}
