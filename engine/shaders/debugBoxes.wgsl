#include "common/frame.wgsl"

// Debug view of the object culling: boxes as lines (12 edges = 24 vertices per box, one instance per box).
//   vsNodes:   BVH nodes where the CPU frustum walk decided something
//              green = fully inside the view (all its objects accepted at once)
//              yellow = leaf on the edge of the view (its objects tested one by one)
//              red = outside (rejected with everything below it)
//   vsObjects: this frame's candidates (passed the frustum test), by what the GPU cull pass decided
//              white = drawn as full mesh, blue = drawn as impostor, red = hidden behind terrain (Hi-Z)
// Drawn without depth test, so boxes behind hills are visible too. Only boxes whose center is within
// frame.debugLines.x..y meters of the camera (debug panel setting), so the view stays readable.

struct Box {
  lo: vec4f, // min xyz, w = result (nodes)
  hi: vec4f, // max xyz
}

@group(1) @binding(0) var<storage, read> nodeBoxes: array<Box>;
@group(1) @binding(1) var<storage, read> objectBoxes: array<Box>; // per instance (BVH order)
@group(1) @binding(2) var<storage, read> candidates: array<u32>;
@group(1) @binding(3) var<storage, read> results: array<u32>;     // per candidate, from objectCull.wgsl

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) color: vec3f,
}

// the 12 edges of a box, as pairs of corner numbers (corner bits: 1 = max x, 2 = max y, 4 = max z)
const EDGES = array<u32, 24>(0u, 1u, 2u, 3u, 4u, 5u, 6u, 7u, 0u, 2u, 1u, 3u, 4u, 6u, 5u, 7u, 0u, 4u, 1u, 5u, 2u, 6u, 3u, 7u);

fn boxVertex(b: Box, vi: u32, color: vec3f) -> VsOut {
  let k = EDGES[vi];
  let p = select(b.lo.xyz, b.hi.xyz, vec3<bool>((k & 1u) != 0u, (k & 2u) != 0u, (k & 4u) != 0u));
  var o: VsOut;
  o.clip = frame.viewProj * vec4f(p, 1.0);
  let d = distance((b.lo.xyz + b.hi.xyz) * 0.5, frame.camPos.xyz);
  if (d < frame.debugLines.x || d > frame.debugLines.y) {
    o.clip = vec4f(2.0, 2.0, 2.0, 1.0); // outside the view: the line is clipped away
  }
  o.color = color;
  return o;
}

@vertex
fn vsNodes(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VsOut {
  let b = nodeBoxes[i];
  let r = u32(b.lo.w);
  let color = select(select(vec3f(1.0, 0.15, 0.1), vec3f(1.0, 0.85, 0.1), r == 1u), vec3f(0.2, 1.0, 0.3), r == 0u);
  return boxVertex(b, vi, color);
}

@vertex
fn vsObjects(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VsOut {
  let b = objectBoxes[candidates[i]];
  let r = results[i];
  let color = select(select(vec3f(1.0, 0.15, 0.1), vec3f(0.3, 0.55, 1.0), r == 2u), vec3f(1.0), r == 1u);
  return boxVertex(b, vi, color);
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  return vec4f(input.color, 1.0);
}
