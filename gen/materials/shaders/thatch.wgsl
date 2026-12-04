// Straw: thatched roofs and straw bales. Tiles. Rows of straw bundles along v, each overlapping the one below it;
// thin strands run along v (down the roof), their ends ragged at each row's lower edge.
// P[0] = baseColor.rgb, colorVariation
// P[1] = rows, strands (per texture, across u), age (0..1: darker, grey), 0
// P[2] = darkColor.rgb (old straw)

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let rows = max(1.0, round(P[1].x));
  let strands = max(8.0, round(P[1].y));
  let fr = uv.y * rows;
  let row = u32(floor(fr)) % u32(rows);
  let t = fract(fr); // 0 = top of the row (under the row above), 1 = its lower edge
  // strands: whole numbers per texture (tiles); each row shifted by a whole number of strands
  let fs = uv.x * strands + floor(rnd(row, 0u, 1u) * 7.0);
  let strand = u32(floor(fs)) % u32(strands);
  let x = fract(fs);
  // each strand ends a little above / at the row's lower edge: ragged edge
  let end = 1.0 - 0.18 * rnd(strand, row, 2u);
  var col = P[0].rgb * (1.0 + P[0].w * (rnd(strand, row, 3u) * 2.0 - 1.0));
  let profile = sqrt(max(1.0 - (2.0 * x - 1.0) * (2.0 * x - 1.0), 0.0)); // round strand
  var h = 0.3 + 0.55 * t * t + 0.12 * profile; // each row rises toward its lower edge (overlap)
  col *= 0.7 + 0.35 * profile;
  if (t > end) {
    // past this strand's end: the row below shows (deep, dark)
    col *= 0.45;
    h = 0.2;
  }
  // a dark shadow line under each row's edge
  col *= 0.65 + 0.35 * smoothstep(0.0, 0.12, t);
  // age: darker, greyer patches
  let patchy = smoothstep(0.3, 0.7, n01(fbm(uv, 4, 4, 5u)));
  col = mix(col, P[2].rgb * (0.7 + 0.5 * profile), P[1].z * (0.4 + 0.6 * patchy));
  writeOut(gid, col, h, 0.9);
}
