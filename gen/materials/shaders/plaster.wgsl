// Daub / plaster walls (between the timber frame of farm houses). Tiles. Lumpy hand-smeared surface, hairline
// cracks, bits of straw in the clay, dirty patches.
// P[0] = baseColor.rgb, colorVariation
// P[1] = lumps (0..1), cracks (0..1), straw (0..1), dirt (0..1)
// P[2] = dirtColor.rgb
// P[3] = strawColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  var h = 0.5 + P[1].x * (0.25 * fbm(uv, 5, 4, 1u) + 0.08 * fbm(uv, 20, 2, 2u));
  var col = P[0].rgb * (1.0 + P[0].w * fbm(uv, 4, 4, 3u)) * (0.9 + 0.2 * n01(fbm(uv, 48, 2, 4u)));
  // hairline cracks
  let w = worley(uv, 7, 0.9, 5u);
  let crack = (1.0 - smoothstep(0.0, 0.015, w.f2 - w.f1)) * step(0.4, n01(fbm(uv, 3, 3, 6u))) * P[1].y;
  col *= 1.0 - 0.5 * crack;
  h -= 0.2 * crack;
  // straw bits mixed into the clay: short light lines in random directions
  let cells = 40;
  let p = uv * f32(cells);
  let ic = vec2<i32>(floor(p));
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let c = ic + vec2<i32>(dx, dy);
      let wc = wrapCell(c, cells);
      if (rnd(wc.x, wc.y, 7u) > P[1].z * 0.6) {
        continue;
      }
      let root = vec2f(c) + vec2f(rnd(wc.x, wc.y, 8u), rnd(wc.x, wc.y, 9u));
      let a = rnd(wc.x, wc.y, 10u) * 6.2831853;
      let s = segment(p, root, root + vec2f(cos(a), sin(a)) * 0.9);
      if (s.x < 0.06) {
        col = P[3].rgb * (0.8 + 0.3 * rnd(wc.x, wc.y, 11u));
        h += 0.03;
      }
    }
  }
  // dirty patches
  let d = smoothstep(0.5, 0.8, n01(fbm(uv, 3, 4, 12u)) + (P[1].w - 0.5) * 0.6) * P[1].w;
  col = mix(col, P[2].rgb, d * 0.6);
  writeOut(gid, col, h, 0.95);
}
