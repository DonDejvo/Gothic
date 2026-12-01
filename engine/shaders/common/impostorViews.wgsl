// Impostor views, shared by the bake (impostorBake.wgsl) and the game (impostor.wgsl).
// Must match gen/models/impostor.js.
//
// 9 pictures per model (each variant has its own), 64 x 64 px each, in one row: a 576 x 64 atlas.
//   views 0..7: from the side at eye height, every 45° around the model (view v looks from the direction
//               (cos(v * 45°), 0, sin(v * 45°)) in model space). The game blends the 2 nearest ones.
//   view 8:     from straight above, shown on a flat quad when looking down steeply (from hills).
// Normals are stored relative to each picture (x = right, y = up, z = toward the camera); the game turns them
// back into model space with the same picture frame (viewBasis), so lighting follows the time of day.

const IMPOSTOR_SIDES = 8u;
const IMPOSTOR_TOP = 8u;
const IMPOSTOR_COLUMNS = 9.0;
const IMPOSTOR_STEP = 0.7853981634; // 45°

// direction from the model toward the camera of view v
fn impostorViewDir(v: u32) -> vec3f {
  if (v == IMPOSTOR_TOP) {
    return vec3f(0.0, 1.0, 0.0);
  }
  let a = f32(v) * IMPOSTOR_STEP;
  return vec3f(cos(a), 0.0, sin(a));
}

// Camera frame for looking at the model from direction d (pointing from the model toward the camera):
// right and up of the picture. The same in the bake and in the game, so pictures line up.
struct ViewBasis {
  right: vec3f,
  up: vec3f,
}

fn viewBasis(d: vec3f) -> ViewBasis {
  let f = -d;
  var refUp = vec3f(0.0, 1.0, 0.0);
  if (abs(d.y) > 0.999) {
    refUp = vec3f(0.0, 0.0, -1.0);
  }
  var b: ViewBasis;
  b.right = normalize(cross(f, refUp));
  b.up = cross(b.right, f);
  return b;
}
