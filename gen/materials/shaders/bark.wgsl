// Tree bark, wrapped around trunks and branches: u = around, v = along (both tile).
// P[0] = baseColor.rgb, colorVariation
// P[1] = style (0 plates, 1 furrows, 2 birch, 3 smooth), columns (pattern repeats around), stretch, depth
// P[2] = crackColor.rgb, lichen
// P[3] = lichenColor.rgb

// Cellular noise with nx cells across and ny cells along (elongated cells, still tiling).
fn worleyA(uv: vec2f, nx: i32, ny: i32, jitter: f32, salt: u32) -> Cell {
  let p = uv * vec2f(f32(nx), f32(ny));
  let i = vec2<i32>(floor(p));
  let scale = vec2f(1.0, f32(nx) / f32(ny)); // measure distances in "around" units so cells look stretched
  var r: Cell;
  r.f1 = 1e9;
  r.f2 = 1e9;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let c = i + vec2<i32>(dx, dy);
      let w = vec2<u32>(u32(((c.x % nx) + nx) % nx), u32(((c.y % ny) + ny) % ny));
      let o = vec2f(rnd(w.x, w.y, salt), rnd(w.x, w.y, salt + 1u));
      let pt = vec2f(c) + 0.5 + (o - 0.5) * jitter;
      let d = length((p - pt) / scale);
      if (d < r.f1) {
        r.f2 = r.f1;
        r.f1 = d;
        r.id = w;
        r.center = pt;
      } else if (d < r.f2) {
        r.f2 = d;
      }
    }
  }
  return r;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let base = P[0].rgb;
  let variation = P[0].w;
  let style = u32(P[1].x);
  let cols = max(i32(P[1].y), 1);
  let stretch = max(P[1].z, 1.0);
  let depth = P[1].w;
  let crackColor = P[2].rgb;
  let lichen = P[2].w;

  let grain = n01(fbm(uv, 64, 2, 1u));
  let warp = fbm(uv, 4, 3, 2u);
  var col = base * (1.0 + variation * fbm(uv, 6, 3, 3u));
  var h = 0.5;
  var rough = 0.85;

  if (style == 0u) {
    // plates (pine): flat elongated plates separated by deep dark cracks
    let c = worleyA(uv + vec2f(warp * 0.02, 0.0), cols, max(i32(f32(cols) / stretch), 1), 0.8, 4u);
    let edge = c.f2 - c.f1;
    let crack = 1.0 - smoothstep(0.02, 0.06 + 0.04 * grain, edge);
    let plate = rnd(c.id.x, c.id.y, 5u);
    h = 0.55 + 0.25 * plate - crack * depth;
    col *= 0.85 + 0.3 * plate;
    col = mix(col, crackColor, crack);
  } else if (style == 1u) {
    // furrows (oak, beech when deep, swamp trees): long ridges with wandering valleys between them
    let x = uv.x * f32(cols) + warp * 0.6 + fbm(uv, 8, 2, 6u) * 0.15;
    let ridge = pow(abs(sin(3.14159265 * x)), 0.6);
    let breaks = smoothstep(0.55, 0.8, n01(fbm(uv, 12, 3, 7u)));
    h = 0.3 + 0.6 * ridge * (1.0 - 0.4 * breaks);
    col = mix(crackColor, col, smoothstep(0.15, 0.6, ridge));
  } else if (style == 2u) {
    // birch: light smooth bark with dark horizontal dashes (lenticels) and dark patches
    let c = worleyA(uv, cols * 2, cols * 8, 0.9, 8u);
    let dash = (1.0 - smoothstep(0.08, 0.16, c.f1)) * step(0.45, rnd(c.id.x, c.id.y, 9u));
    let blotch = smoothstep(0.6, 0.75, n01(fbm(uv + vec2f(0.0, warp * 0.1), 5, 4, 10u)));
    col = mix(col, crackColor, max(dash, blotch * 0.85));
    h = 0.6 - 0.25 * dash - 0.1 * blotch;
    rough = 0.6;
  } else {
    // smooth (dead wood without bark): pale grey with long thin splits
    let x = uv.x * f32(cols) + warp * 0.8;
    // a split where x is close to a whole number (the edge between two strips), wobbling in width
    let split = smoothstep(0.43, 0.48, abs(fract(x) - 0.5) + 0.04 * fbm(uv, 10, 2, 11u));
    let fibers = n01(fbm(vec2f(uv.x, uv.y * 0.25), 48, 2, 12u));
    h = 0.6 + 0.1 * fibers - split * depth * 0.6;
    col *= 0.9 + 0.2 * fibers;
    col = mix(col, crackColor, split);
    rough = 0.75;
  }
  h += 0.05 * grain;
  col *= 0.9 + 0.2 * grain;

  if (lichen > 0.0) {
    // grey-green lichen/moss patches, more on the raised parts
    let m = smoothstep(0.6, 0.72, n01(fbm(uv, 5, 4, 13u)) + (lichen - 0.5) * 0.6 + (h - 0.5) * 0.2);
    col = mix(col, P[3].rgb * (0.8 + 0.4 * grain), m);
    rough = mix(rough, 0.95, m);
  }
  writeOut(gid, col, h, rough);
}
