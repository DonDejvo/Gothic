// P[0] = baseColor.rgb, colorVariation
// P[1] = density, dryness, bladeLength, bladeWidth   (lengths as a fraction of the texture width)
// P[2] = soilColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let base = P[0].rgb;
  let variation = P[0].w;
  let density = P[1].x;
  let dryness = P[1].y;
  let bladeLen = P[1].z;
  let bladeWidth = P[1].w;

  // soil visible between blades
  var h = 0.1 + 0.08 * n01(fbm(uv, 8, 3, 1u));
  var col = P[2].rgb * (0.75 + 0.5 * n01(fbm(uv, 16, 3, 2u)));
  var rough = 0.95;

  // blades lean in a direction that changes slowly across the texture (a "combed" look)
  let lean = fbm(uv, 3, 2, 3u) * 3.14159;

  // 4 layers of blades on finer and finer cell grids; each cell holds at most one blade.
  // A blade is a tapered line from its root to its tip; it rises toward the tip, and where blades
  // overlap the highest one wins.
  for (var layer = 0; layer < 4; layer++) {
    let cells = 20 + layer * 8;
    let p = uv * f32(cells);
    let ic = vec2<i32>(floor(p));
    let salt = 100u + u32(layer) * 16u;
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        let c = ic + vec2<i32>(dx, dy);
        let w = wrapCell(c, cells);
        if (rnd(w.x, w.y, salt) > density) {
          continue;
        }
        let root = vec2f(c) + vec2f(rnd(w.x, w.y, salt + 1u), rnd(w.x, w.y, salt + 2u));
        let ang = lean + (rnd(w.x, w.y, salt + 3u) - 0.5) * 2.5;
        let len = bladeLen * f32(cells) * (0.6 + 0.8 * rnd(w.x, w.y, salt + 4u));
        let tip = root + vec2f(cos(ang), sin(ang)) * len;
        let s = segment(p, root, tip);
        let halfWidth = bladeWidth * f32(cells) * (1.0 - 0.8 * s.y);
        if (s.x < halfWidth) {
          let across = s.x / halfWidth;
          let bh = (0.3 + 0.55 * s.y + 0.15 * rnd(w.x, w.y, salt + 5u)) * (1.0 - 0.3 * across * across);
          if (bh > h) {
            h = bh;
            var bc = base * (1.0 + variation * (rnd(w.x, w.y, salt + 6u) * 2.0 - 1.0));
            let dry = step(1.0 - dryness, rnd(w.x, w.y, salt + 7u));
            bc = mix(bc, vec3f(0.66, 0.58, 0.34), dry * 0.8);
            col = bc * (0.7 + 0.45 * s.y);
            rough = 0.7;
          }
        }
      }
    }
  }
  writeOut(gid, col, h, rough);
}
