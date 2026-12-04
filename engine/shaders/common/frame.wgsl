// Per-frame values shared by every shader. Layout must match engine/render/frame.js.
struct Frame {
  viewProj: mat4x4f,
  camPos: vec4f,      // xyz = camera position, w = time in seconds
  camRight: vec4f,    // xyz = camera right, w = tan(half horizontal field of view)
  camUp: vec4f,       // xyz = camera up,    w = tan(half vertical field of view)
  camForward: vec4f,  // xyz = view direction
  sunDir: vec4f,      // xyz = direction TOWARD the sun, w = sun glare 0..1 (looking into the sun by day)
  sunColor: vec4f,
  skyZenith: vec4f,   // sky color straight up
  skyHorizon: vec4f,  // sky color at the horizon (also the fog color)
  fog: vec4f,         // x = density per meter, y = height falloff per meter, z = fog base height, w = stars 0..1
  debug: vec4f,       // x = tint squares by level, y = grid lines, z = region colors instead of textures,
                      // w = render distance (m): fog reaches full strength there
  water: vec4f,       // x = 1 if the camera is under water, y = height of that water's surface
  horizon: vec4f,     // x = meters per horizon map texel, y = 1 if there is a horizon map (else no terrain shadows),
                      // z = lowest terrain height, w = meters per heightmap step (the heightmap texture is r16uint)
  debugLines: vec4f,  // x..y = distance range (m) in which debug boxes (BVH nodes, object bounds) are drawn
}

@group(0) @binding(0) var<uniform> frame: Frame;

// A heightmap texel (r16uint: 0..65535 steps above the lowest height) -> meters.
fn heightValue(v: u32) -> f32 {
  return frame.horizon.z + f32(v) * frame.horizon.w;
}
