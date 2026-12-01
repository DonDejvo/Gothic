// P[0] = baseColor.rgb, colorVariation
// P[1] = crackDensity, layering, moss, wetness
// P[2] = mossColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let base = P[0].rgb;
  let variation = P[0].w;
  let crack = P[1].x;
  let layering = P[1].y;
  let moss = P[1].z;
  let wet = P[1].w;

  // warp the coordinates with low-frequency noise so shapes aren't grid-aligned
  // (the warp itself tiles, so the result still tiles)
  let q = uv + vec2f(fbm(uv, 3, 3, 1u), fbm(uv, 3, 3, 2u)) * 0.06;
  var h = 0.55 * ridged(q, 3, 5, 3u) + 0.35 * n01(fbm(q, 6, 4, 4u));

  // strata: wavy horizontal bands (7 bands across the texture, so they tile)
  let band = n01(sin((q.y * 7.0 + fbm(q, 2, 3, 5u) * 0.6) * 6.2831853));
  h = mix(h, h * 0.6 + 0.4 * band * band, layering);

  // big cracks between large Worley cells, smaller ones between small cells
  let w1 = worley(q, 4, 0.9, 6u);
  let w2 = worley(q, 9, 0.9, 7u);
  // crack width also wobbles along the crack, so they don't look like a uniform net
  let wobble = n01(fbm(q, 12, 2, 12u));
  let c1 = (1.0 - smoothstep(0.0, (0.01 + 0.04 * crack) * (0.4 + wobble), w1.f2 - w1.f1)) * step(0.05, crack);
  let c2 = (1.0 - smoothstep(0.0, (0.006 + 0.02 * crack) * wobble, w2.f2 - w2.f1)) * crack * 0.5;
  let cracks = max(c1, c2);
  h -= cracks * 0.3;

  let facet = 1.0 + 0.08 * (rnd(w1.id.x, w1.id.y, 8u) * 2.0 - 1.0);
  var col = base * (1.0 + variation * fbm(q, 8, 4, 9u)) * facet;
  col *= mix(1.0, 0.85 + 0.3 * band, layering);
  col *= 1.0 - cracks * 0.55;

  let grain = n01(fbm(uv, 96, 2, 10u));
  col *= 0.88 + 0.24 * grain;
  h += 0.03 * grain;

  var rough = 0.8;
  if (moss > 0.0) {
    // moss prefers higher spots
    let m = smoothstep(0.55, 0.7, n01(fbm(uv, 5, 4, 11u)) + (moss - 0.5) * 0.7 + (h - 0.5) * 0.3);
    col = mix(col, P[2].rgb * (0.7 + 0.6 * grain), m);
    rough = mix(rough, 0.95, m);
  }
  col *= 1.0 - wet * 0.4;
  rough = mix(rough, 0.15, wet);
  writeOut(gid, col, h, rough);
}
