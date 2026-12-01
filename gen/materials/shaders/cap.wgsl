// Mushroom cap seen from above, mapped onto the cap: u = around (tiles), v = from the top center (0) to the rim (1).
//   base color with fine radial streaks (along v), optional round spots (worley cells, some of them), a darker
//   rim toward v = 1 where the cap curls under.
// P[0] = baseColor.rgb, colorVariation
// P[1] = spotSize (0..1 of a cell), spotCells (cells across), spots (share of cells with a spot), 0
// P[2] = spotColor.rgb
// P[3] = rimColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  var col = P[0].rgb * (1.0 + P[0].w * fbm(uv, 5, 3, 1u));
  // fine streaks running from the center to the rim
  let streak = n01(fbm(vec2f(uv.x, uv.y * 0.125), 48, 2, 2u));
  col *= 0.88 + 0.24 * streak;
  var h = 0.55 + 0.08 * streak;
  // spots: round, slightly irregular, only in some cells
  let n = i32(P[1].y);
  let cell = worley(uv + fbm(uv, 8, 2, 3u) * 0.01, n, 0.85, 4u);
  let has = step(rnd(cell.id.x, cell.id.y, 5u), P[1].z);
  let r = P[1].x * 0.5 * (0.6 + 0.8 * rnd(cell.id.x, cell.id.y, 6u));
  let spot = (1.0 - smoothstep(r * 0.75, r, cell.f1)) * has;
  col = mix(col, P[2].rgb * (0.9 + 0.2 * streak), spot);
  h += spot * 0.2;
  // the rim: darker where the cap curls under
  let rim = smoothstep(0.55, 1.0, uv.y);
  col = mix(col, P[3].rgb, rim * 0.8);
  h -= rim * 0.1;
  writeOut(gid, col, h, 0.55);
}
