// Woven cloth: sacks (burlap), bed linen. Tiles. Threads along u and v going over and under each other.
// P[0] = baseColor.rgb, colorVariation
// P[1] = threads (per texture, each way), coarseness (0..1: uneven, hairy), stains (0..1), 0
// P[2] = stainColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let n = max(4.0, round(P[1].x));
  let c = P[1].y;
  let f = uv * n;
  let cell = vec2<u32>(floor(f)) % vec2<u32>(u32(n));
  let q = fract(f);
  // which thread is on top in this cell: checkerboard (plain weave)
  let warpUp = ((cell.x + cell.y) & 1u) == 0u;
  let th = select(cell.y, cell.x, warpUp);
  // the top thread is highest in the middle of its pass; across its width it is round
  let along = select(q.x, q.y, warpUp);
  let acrossT = select(q.y, q.x, warpUp);
  let round_ = sqrt(max(1.0 - (2.0 * acrossT - 1.0) * (2.0 * acrossT - 1.0), 0.0));
  let bulge = sin(along * 3.14159);
  let thick = 1.0 + c * 0.5 * (rnd(th, 0u, 1u) * 2.0 - 1.0);
  var h = (0.35 * round_ + 0.35 * bulge) * thick + 0.15;
  let tone = 1.0 + P[0].w * (rnd(th, 1u, 2u) * 2.0 - 1.0);
  var col = P[0].rgb * tone * (0.7 + 0.45 * h);
  // dark gaps between threads
  let gap = 1.0 - smoothstep(0.0, 0.18, min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y)));
  col *= 1.0 - 0.45 * gap * (0.5 + c);
  h *= 1.0 - 0.5 * gap;
  // hairy fibers: fine noise
  col *= 1.0 + c * 0.2 * fbm(uv, 96, 2, 3u);
  // stains
  let s = smoothstep(0.55, 0.75, n01(fbm(uv, 4, 4, 4u)) + (P[1].z - 0.5) * 0.5) * P[1].z;
  col = mix(col, P[2].rgb * (0.8 + 0.4 * h), s * 0.7);
  writeOut(gid, col, h, 0.95);
}
