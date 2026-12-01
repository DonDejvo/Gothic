// Impostor views, shared by the bake (impostorBake.wgsl) and the game (impostor.wgsl).
// Must match gen/models/impostor.js.
//
// 2 pictures per model group, 128 x 128 px each, side by side in a 256 x 128 atlas:
//   view 0 (left):  from the side, at eye height. The game shows it on a quad that always faces the camera,
//                   so it turns smoothly with the camera (every side of the object looks the same).
//   view 1 (right): from straight above, faded in when looking down steeply (from hills).
// Normals are stored relative to each picture (x = right, y = up, z = toward the camera), so the side
// picture is lit correctly from whichever side it is seen.

const IMPOSTOR_SIDE = 0u;
const IMPOSTOR_TOP = 1u;
const IMPOSTOR_COLUMNS = 2.0;

// direction from the model toward the camera of view v
fn impostorViewDir(v: u32) -> vec3f {
  if (v == IMPOSTOR_TOP) {
    return vec3f(0.0, 1.0, 0.0);
  }
  return vec3f(1.0, 0.0, 0.0);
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
