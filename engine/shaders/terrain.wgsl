#include "common/frame.wgsl"
#include "common/noise.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/terrainGround.wgsl"

// Terrain: every selected quadtree square is one instance of the same grid mesh (engine/render/terrainPass.js).
// Bindings, heights, the crack fix and the ground's look: common/terrainGround.wgsl.

// 1 only for the pipeline that draws the few squares with a cave opening: a shader that may "discard" pixels keeps
// the GPU from rejecting hidden pixels early, so the rest of the terrain uses the variant without it.
override HOLES: u32 = 0u;

struct VsIn {
  @location(0) grid: vec2<i32>, // grid coordinate 0..CELLS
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
}

@vertex
fn vs(input: VsIn) -> VsOut {
  let info = u32(input.square.w);
  let c = snapGrid(input.grid, info);
  let cellSize = input.square.z / f32(CELLS);
  let xz = input.square.xy + vec2f(c) * cellSize;

  // squares are powers of two in size, so every vertex lands exactly on a texel
  let h = heightAt(vec2<i32>(round(xz)));

  var o: VsOut;
  o.world = vec3f(xz.x, h, xz.y);
  o.clip = frame.viewProj * vec4f(o.world, 1.0);
  o.gridPos = vec2f(c);
  o.level = f32(info & 7u);
  return o;
}

fn levelColor(level: f32) -> vec3f {
  return 0.5 + 0.5 * cos(6.2831 * (level / 7.0 + vec3f(0.0, 0.33, 0.67)));
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let xz = input.world.xz;

  // grid: the triangle edges = the cell sides + each cell's diagonal from (i+1, j) to (i, j+1) (as in the index
  // buffer), ~1 pixel wide (fwidth and derivatives need "uniform control flow": they run before any branch)
  let gw = max(fwidth(input.gridPos), vec2f(1e-4));
  let gd = abs(fract(input.gridPos - 0.5) - 0.5) / gw;
  let f = fract(input.gridPos);
  let diag = abs(f.x + f.y - 1.0) / max(fwidth(input.gridPos.x + input.gridPos.y), 1e-4);
  let gridLine = 1.0 - clamp(min(min(gd.x, gd.y), diag), 0.0, 1.0);
  let uv = xz / surface.tileMeters;

  let g = groundLook(xz, dpdx(uv), dpdy(uv));
  var color = shade(g.albedo, g.normal, g.ao, input.world, 1.0, bakedAt(xz));

  if (frame.debug.x > 0.5) {
    color = mix(color, levelColor(input.level) * 0.6, 0.5);
  }
  if (frame.debug.y > 0.5) {
    color = withGrid(color, gridLine);
  }
  // cave opening: the cave mesh is drawn there instead (it reaches 60 cm under this edge + a skirt hangs down there: no gap)
  if (HOLES != 0u && holeMask(xz) < 0.0) {
    discard;
  }
  return vec4f(toDisplay(applyFog(color, input.world)), 1.0);
}
