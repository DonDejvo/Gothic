#include "common/frame.wgsl"

// Debug lines (model lab: the collider wireframe). Positions in world space, one color per draw, drawn on top of
// everything (no depth test) so the collider is visible inside the model.

struct Line {
  color: vec4f,
}
@group(1) @binding(0) var<uniform> line: Line;

@vertex
fn vs(@location(0) p: vec3f) -> @builtin(position) vec4f {
  return frame.viewProj * vec4f(p, 1.0);
}

@fragment
fn fs() -> @location(0) vec4f {
  return line.color;
}
