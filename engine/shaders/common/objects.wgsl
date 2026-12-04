// Placed objects (trees, rocks, ...): shared by the cull pass and the object shaders.
// Layouts must match engine/render/objectPass.js.

struct Instance {
  pos: vec3f,   // world position of the model origin (bottom of the trunk)
  yaw: f32,     // rotation around y, radians
  scale: f32,
  model: u32,   // index into models
  dark: f32,    // 0 = in daylight; toward 1 = deep in a cave (no sun / sky light), from objects.bin
  pad1: u32,
}

// 64 bytes
struct Model {
  sphere: vec4f,         // bounding sphere at scale 1: center (model space), radius (culling)
  impostorSphere: vec4f, // the sphere the model's impostor pictures were taken of (the quads' center + size)
  lodDistances: vec2f,   // x = impostor from this distance (1e9 = never), y = impostor texture layer
  firstIndex: u32,       // where its triangles start in the shared index buffer
  triangleCount: u32,
  clusterCount: u32,     // ceil(triangleCount / CLUSTER_TRIANGLES)
  shading: u32,          // 0 opaque, 1 cutout, 2 triplanar: which mesh draw it goes into
  spinY: f32,            // windmill sails: vertices flagged "spins" (4) turn around the axis along model x
  spinZ: f32,            //   through (y, z) = (spinY, spinZ), model space
}

// Meshes are drawn in clusters: cluster c of a model = its triangles c * 64 .. c * 64 + 63 (the model lab sorts
// the triangles so each run of 64 is a compact patch). Every cluster is drawn as 192 vertices; the last one
// of a model is padded with zero-size triangles. A draw-list entry = (instance index << 12) | cluster.
const CLUSTER_TRIANGLES = 64u;
const CLUSTER_VERTICES = 192u;
const CLUSTER_BITS = 12u;

// rotate around the y axis (same direction as the player yaw: 0 = north)
fn rotateYaw(v: vec3f, yaw: f32) -> vec3f {
  let c = cos(yaw);
  let s = sin(yaw);
  return vec3f(c * v.x - s * v.z, v.y, s * v.x + c * v.z);
}
