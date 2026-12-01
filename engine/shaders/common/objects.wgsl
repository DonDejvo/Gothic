// Placed objects (trees, rocks, ...): shared by the cull pass and the object shader.
// Layouts must match engine/render/objectPass.js.

struct Instance {
  pos: vec3f,   // world position of the model origin (bottom of the trunk)
  yaw: f32,     // rotation around y, radians
  scale: f32,
  model: u32,   // index into models
  pad0: u32,
  pad1: u32,
}

struct Model {
  sphere: vec4f,         // bounding sphere at scale 1: center (model space), radius (culling)
  impostorSphere: vec4f, // the sphere the group's impostor pictures were taken of (the quad's center + size)
  lodDistances: vec2f, // x = impostor from this distance (1e9 = never), y = impostor texture layer
  base: u32,           // first slot of this model's mesh list in `visible`
  count: u32,          // objects of this model = capacity of its mesh list
}

// rotate around the y axis (same direction as the player yaw: 0 = north)
fn rotateYaw(v: vec3f, yaw: f32) -> vec3f {
  let c = cos(yaw);
  let s = sin(yaw);
  return vec3f(c * v.x - s * v.z, v.y, s * v.x + c * v.z);
}
