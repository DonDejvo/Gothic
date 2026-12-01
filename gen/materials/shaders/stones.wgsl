// P[0] = baseColor.rgb, colorVariation
// P[1] = stoneSize (fraction of texture width), stoneDensity
// P[2] = gapColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let base = P[0].rgb;
  let variation = P[0].w;
  let cells = max(2, i32(round(1.0 / P[1].x)));
  let density = P[1].y;

  // one stone per Worley cell; f2 - f1 grows from 0 at the cell border toward the middle
  let w = worley(uv, cells, 0.85, 1u);
  let edge = w.f2 - w.f1;
  let grain = n01(fbm(uv, 64, 2, 4u));

  var h = 0.2 + 0.08 * n01(fbm(uv, 16, 3, 2u));
  var col = P[2].rgb * (0.8 + 0.4 * grain);
  var rough = 0.95;

  if (rnd(w.id.x, w.id.y, 5u) < density) {
    let s = smoothstep(0.04, 0.4, edge);
    if (s > 0.0) {
      let own = 0.75 + 0.25 * rnd(w.id.x, w.id.y, 6u);
      let sh = (0.3 + 0.6 * sqrt(s)) * own + 0.05 * fbm(uv, cells * 4, 2, 7u);
      if (sh > h) {
        h = sh;
        let tint = 1.0 + variation * (rnd(w.id.x, w.id.y, 8u) * 2.0 - 1.0);
        let hue = vec3f(rnd(w.id.x, w.id.y, 9u), rnd(w.id.x, w.id.y, 10u), rnd(w.id.x, w.id.y, 11u)) * 0.03 - 0.015;
        col = (base * tint + hue) * (0.85 + 0.3 * grain);
        rough = 0.6;
      }
    }
  }
  writeOut(gid, col, h, rough);
}
