// Wooden boards (walls, floors, fences, furniture, beams). Tiles. Boards run along u (left-right); `boards` of
// them stacked along v, each made of pieces joined at a random place (staggered), with a dark gap between boards.
// P[0] = baseColor.rgb, colorVariation
// P[1] = boards (count along v), grain (0..1), knots (0..1), weathering (0..1: grey, dry)
// P[2] = gapColor.rgb, joints (pieces per board, along u)
// P[3] = weatherColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let boards = max(1.0, round(P[1].x));
  let fb = uv.y * boards;
  let k = u32(floor(fb)) % u32(boards); // board number
  let across = fract(fb); // 0..1 across this board
  // where along u this board's pieces are joined (staggered from board to board)
  let joints = max(1.0, round(P[2].w));
  let shifted = fract(uv.x + rnd(k, 0u, 1u));
  let piece = u32(floor(shifted * joints));
  let along = fract(shifted * joints);

  // each piece its own shade
  let shade = 1.0 + P[0].w * (rnd(k, piece, 2u) * 2.0 - 1.0);
  // grain: wavy lines along u (periodic: whole numbers of waves per texture)
  let wob = fbm(uv, 4, 3, 3u + k) * 0.6 + fbm(uv, 12, 2, 4u) * 0.15;
  let lines = sin((across * 9.0 + wob * 3.0 + rnd(k, piece, 5u) * 6.0) * 6.2831853);
  let grain = P[1].y * (0.5 + 0.5 * lines);
  var col = P[0].rgb * shade * (1.0 - 0.25 * grain);
  var h = 0.6 - 0.05 * grain;
  var rough = 0.75;

  // knots: dark ellipses stretched along the board
  let kn = i32(boards) * 3;
  let w = worley(uv, kn, 0.9, 10u);
  if (rnd(w.id.x, w.id.y, 11u) < P[1].z * 0.4) {
    let rel = uv * f32(kn) - w.center;
    let e = length(vec2f(rel.x * 0.6, rel.y * 1.6));
    let knot = 1.0 - smoothstep(0.1, 0.22, e);
    let ring = (1.0 - smoothstep(0.0, 0.05, abs(e - 0.26))) * 0.5;
    col *= 1.0 - 0.55 * knot - 0.2 * ring;
    h -= 0.06 * knot;
  }

  // weathering: patches gone grey and dry
  let wx = smoothstep(0.35, 0.75, n01(fbm(uv, 3, 4, 20u)) + (P[1].w - 0.5) * 0.8);
  col = mix(col, P[3].rgb * (0.85 + 0.3 * grain), wx * P[1].w);
  rough = mix(rough, 0.95, wx * P[1].w);

  // edges: rounded board edges, a dark gap between boards and at the joints
  let edge = min(across, 1.0 - across);
  let gap = 1.0 - smoothstep(0.015, 0.035, edge);
  let joint = 1.0 - smoothstep(0.003, 0.008, min(along, 1.0 - along) / joints);
  h -= 0.25 * smoothstep(0.08, 0.0, edge);
  let g = max(gap, joint);
  col = mix(col, P[2].rgb, g);
  h = mix(h, 0.15, g);
  writeOut(gid, col, h, rough);
}
