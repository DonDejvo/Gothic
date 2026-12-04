// The terrain's textures and functions, shared by terrain.wgsl and cave.wgsl (bind group 1 = the terrain's bind
// group, engine/render/terrainPass.js). The cave shader uses them where a cave opening meets the ground: there the
// cave mesh must lie exactly on the terrain as drawn and look exactly like it.

// Heights, one texel per meter, as steps above the lowest height (r16uint, heightValue() in frame.wgsl). Read with
// textureLoad (exact texel, no filtering).
@group(1) @binding(0) var heightTex: texture_2d<u32>;
// Splat map, one texel per 2 m: x = texture layer A, y = layer B, z = weight of B (0..255), w = unused.
@group(1) @binding(1) var splatTex: texture_2d<u32>;
// One layer per terrain texture (same index as in the splat map).
@group(1) @binding(2) var albedoTex: texture_2d_array<f32>; // rgb = color (sRGB-encoded), a = height
@group(1) @binding(3) var normalTex: texture_2d_array<f32>; // rg = normal along +x/+z, b = roughness, a = AO
@group(1) @binding(4) var surfaceSampler: sampler;
@group(1) @binding(5) var<uniform> surface: Surface;
// Cave openings (world/caves.json holes): one texel per 32 m tile, 0 = no opening in this tile, else the tile's
// layer in holeAtlas + 1.
@group(1) @binding(6) var holePages: texture_2d<u32>;
// Baked light from static lights (world editor), 2 m per texel, sqrt-encoded (see decodeBaked).
@group(1) @binding(7) var bakedLight: texture_2d<f32>;
// Hole mask per tile: 129 x 129 samples 0.25 m apart (the border samples are the same in both neighbors),
// value = mask * 0.5 + 0.5, mask = meters to the edge of the opening, < 0 = inside the opening.
@group(1) @binding(8) var holeAtlas: texture_2d_array<f32>;

struct Surface {
  tileMeters: f32,    // one texture repeat covers this many meters
  splatSpacing: f32,  // meters between splat texels
  pad0: f32,
  pad1: f32,
  colors: array<vec4f, 32>, // fallback / debug color of each layer (sRGB)
}

override CELLS: i32 = 16; // grid cells per square side (engine/world/quadtree.js GRID_CELLS)
const HOLE_TILE = 32.0;
const HOLE_SAMPLES = 129;

fn heightAt(t: vec2<i32>) -> f32 {
  let maxT = vec2<i32>(textureDimensions(heightTex)) - vec2<i32>(1);
  return heightValue(textureLoad(heightTex, clamp(t, vec2<i32>(0), maxT), 0).r);
}

const TERRAIN_STEP = 2; // meters between vertices of the full-detail terrain mesh (quadtree.js TERRAIN_STEP)

// Height of the FULL-detail terrain mesh at xz: 2 m cells, each two triangles split along the diagonal from
// (i+1, j) to (i, j+1).
fn heightTriangle(xz: vec2f) -> f32 {
  let g = xz / f32(TERRAIN_STEP);
  let base = floor(g);
  let f = g - base;
  let t = vec2<i32>(base) * TERRAIN_STEP;
  let dx = vec2<i32>(TERRAIN_STEP, 0);
  let dz = vec2<i32>(0, TERRAIN_STEP);
  if (f.x + f.y <= 1.0) {
    let a = heightAt(t);
    return a + (heightAt(t + dx) - a) * f.x + (heightAt(t + dz) - a) * f.y;
  }
  let d = heightAt(t + dx + dz);
  return d + (heightAt(t + dz) - d) * (1.0 - f.x) + (heightAt(t + dx) - d) * (1.0 - f.y);
}

// Cracks: on a side that touches a coarser neighbor (its vertices are 2^diff of ours apart), each vertex
// in between two of the neighbor's vertices is moved onto the previous one. The triangles touching it
// become zero-sized (free to draw) and both squares end up with exactly the same edge vertices, computed
// the same way: watertight. (Putting the vertex ON the neighbor's edge line instead leaves a "T-junction",
// where rounding can drop single pixels: visible as blue sky dots in the Hi-Z debug view.)
// (A neighbor more levels coarser than the grid has cells: the whole side collapses onto its two corners.)
fn snapAlong(t: i32, diff: u32) -> i32 {
  let step = min(1 << diff, CELLS);
  return t - t % step;
}

// A square's grid vertex after the crack fix. info = the square's packed level + side info (quadtree.js).
// (corners have even indices along both sides, so they never move)
fn snapGrid(g: vec2<i32>, info: u32) -> vec2<i32> {
  var c = g;
  let west = (info >> 3u) & 7u;
  let east = (info >> 6u) & 7u;
  let north = (info >> 9u) & 7u;
  let south = (info >> 12u) & 7u;
  if (c.x == 0 && west > 0u) {
    c.y = snapAlong(c.y, west);
  } else if (c.x == CELLS && east > 0u) {
    c.y = snapAlong(c.y, east);
  } else if (c.y == 0 && north > 0u) {
    c.x = snapAlong(c.x, north);
  } else if (c.y == CELLS && south > 0u) {
    c.x = snapAlong(c.x, south);
  }
  return c;
}

// Height of the terrain AS DRAWN by one square (corner x, z, size, packed info) at xz inside it: find the triangle
// of its (crack-fixed) grid that contains xz and interpolate its 3 corners, exactly like the GPU does when it draws
// the square. The crack fix moves side vertices by at most 2 cells (neighbors differ by at most one level), so the
// triangle is one of the 3 x 3 cells around xz.
fn drawnHeight(square: vec4f, xz: vec2f) -> f32 {
  let s = square.z / f32(CELLS);
  let g = (xz - square.xy) / s;
  let base = clamp(vec2<i32>(floor(g)), vec2<i32>(0), vec2<i32>(CELLS - 1));
  let info = u32(square.w);
  for (var dj = -1; dj <= 1; dj++) {
    for (var di = -1; di <= 1; di++) {
      let cell = base + vec2<i32>(di, dj);
      if (any(cell < vec2<i32>(0)) || any(cell > vec2<i32>(CELLS - 1))) {
        continue;
      }
      let a = vec2f(snapGrid(cell, info));
      let b = vec2f(snapGrid(cell + vec2<i32>(1, 0), info));
      let c = vec2f(snapGrid(cell + vec2<i32>(0, 1), info));
      let d = vec2f(snapGrid(cell + vec2<i32>(1, 1), info));
      // the two triangles (a, c, b) and (b, c, d), as in the index buffer
      for (var t = 0; t < 2; t++) {
        let p0 = select(b, a, t == 0);
        let p1 = c;
        let p2 = select(d, b, t == 0);
        let e1 = p1 - p0;
        let e2 = p2 - p0;
        let den = e1.x * e2.y - e1.y * e2.x;
        if (abs(den) < 1e-6) {
          continue; // squashed to nothing by the crack fix
        }
        let q = g - p0;
        let u = (q.x * e2.y - q.y * e2.x) / den;
        let v = (e1.x * q.y - e1.y * q.x) / den;
        if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) {
          let h0 = heightAt(vec2<i32>(round(square.xy + p0 * s)));
          let h1 = heightAt(vec2<i32>(round(square.xy + p1 * s)));
          let h2 = heightAt(vec2<i32>(round(square.xy + p2 * s)));
          return h0 + (h1 - h0) * u + (h2 - h0) * v;
        }
      }
    }
  }
  return heightTriangle(xz);
}

// 0 = no opening in this 32 m tile, else its layer in holeAtlas + 1
fn holePage(xz: vec2f) -> u32 {
  let dims = vec2<i32>(textureDimensions(holePages));
  let t = vec2<i32>(floor(xz / HOLE_TILE));
  if (any(t < vec2<i32>(0)) || any(t >= dims)) {
    return 0u;
  }
  return textureLoad(holePages, t, 0).r;
}

// Meters to the edge of a cave opening (< 0 = inside it: no terrain), 1 where there is none.
fn holeMask(xz: vec2f) -> f32 {
  let page = holePage(xz);
  if (page == 0u) {
    return 1.0;
  }
  let layer = i32(page - 1u);
  let local = (xz - floor(xz / HOLE_TILE) * HOLE_TILE) * (f32(HOLE_SAMPLES - 1) / HOLE_TILE);
  let i = clamp(vec2<i32>(floor(local)), vec2<i32>(0), vec2<i32>(HOLE_SAMPLES - 2));
  let f = clamp(local - vec2f(i), vec2f(0.0), vec2f(1.0));
  let a = textureLoad(holeAtlas, i, layer, 0).r;
  let b = textureLoad(holeAtlas, i + vec2<i32>(1, 0), layer, 0).r;
  let c = textureLoad(holeAtlas, i + vec2<i32>(0, 1), layer, 0).r;
  let d = textureLoad(holeAtlas, i + vec2<i32>(1, 1), layer, 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * 2.0 - 1.0;
}

// Slope (dh/dx, dh/dz) from the 4 height samples around this point, at the heightmap's 1 m detail no matter
// how coarse the square's mesh is (even the finest mesh has 2 m cells), so lighting doesn't change when a square switches level.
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

struct GroundLook {
  albedo: vec3f, // linear
  normal: vec3f, // world, with the normal map
  ao: f32,
  flat: vec3f,   // world normal without the normal map
}

// The terrain's surface at xz. uv derivatives are passed in (textureSampleGrad), so this also works inside a
// branch (the cave shader calls it only near openings).
fn groundLook(xz: vec2f, uvDx: vec2f, uvDy: vec2f) -> GroundLook {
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
  let albA = textureSampleGrad(albedoTex, surfaceSampler, uv, layerA, uvDx, uvDy);
  let albB = textureSampleGrad(albedoTex, surfaceSampler, uv, layerB, uvDx, uvDy);
  let nrmA = textureSampleGrad(normalTex, surfaceSampler, uv, layerA, uvDx, uvDy);
  let nrmB = textureSampleGrad(normalTex, surfaceSampler, uv, layerB, uvDx, uvDy);

  // Height-based blend: where both textures mix, the one whose surface is locally higher (stones,
  // grass blades) shows on top first, instead of a flat cross-fade. With wB = 0 it's always pure A.
  let t = clamp((wB - 0.5) * 4.0 + (albB.a - albA.a) * 1.5 + 0.5, 0.0, 1.0);
  var g: GroundLook;
  g.albedo = pow(mix(albA.rgb, albB.rgb, t), vec3f(2.2)); // stored sRGB-encoded -> linear
  let nrm = mix(nrmA, nrmB, t);

  // Normal map: texture x/y lie along world +x/+z; tilt them onto the terrain slope.
  let nxy = nrm.rg * 2.0 - 1.0;
  let tangentX = normalize(vec3f(1.0, slope.x, 0.0));
  let tangentZ = normalize(vec3f(0.0, slope.y, 1.0));
  g.normal = normalize(tangentX * nxy.x + tangentZ * nxy.y + n * sqrt(max(1.0 - dot(nxy, nxy), 0.0)));
  g.ao = nrm.a;
  g.flat = n;

  // large, slow brightness variation hides the texture repeating every few meters
  g.albedo *= 0.85 + 0.3 * fbm(xz * 0.015);

  if (frame.debug.z > 0.5) {
    // debug: region colors only (what you also get for a missing texture)
    g.albedo = pow(mix(surface.colors[layerA].rgb, surface.colors[layerB].rgb, t), vec3f(2.2));
    g.normal = n;
    g.ao = 1.0;
  }
  return g;
}

// light map texel i sits at x = 2 i (same grid as the splat map); filtered, so it's smooth
fn bakedAt(xz: vec2f) -> vec3f {
  let bakedUv = (xz / surface.splatSpacing + 0.5) / vec2f(textureDimensions(bakedLight));
  return decodeBaked(textureSampleLevel(bakedLight, surfaceSampler, bakedUv, 0.0).rgb);
}
