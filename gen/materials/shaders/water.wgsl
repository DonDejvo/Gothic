// Water surface detail (tiles), for the game's water shader (engine/shaders/water.wgsl):
//   height (-> normal map in B.xy) = small ripples: smooth noise, folded into sharp crests by `choppiness`
//   B.z ("roughness" slot)         = FOAM PATTERN 0..1: a froth web (bubble borders) times larger patches.
//                                    The game draws foam where this value is above a threshold, so more
//                                    foam (waterfalls, shores) = lower threshold = the web grows and fills.
//   A.rgb                          = foam color (lit by the game like any surface)
// P[0] = foamColor.rgb, ripples (noise cells across the texture)
// P[1] = choppiness, bubbles (froth cells across the texture), colorVariation, 0

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let n = i32(P[0].w);
  let soft = n01(fbm(uv, n, 4, 1u));
  let sharp = ridged(uv, n, 4, 2u);
  let h = mix(soft, sharp, P[1].x);

  // froth: bright borders between bubbles of several sizes, thinned out by larger patches
  let b = i32(P[1].y);
  let c1 = worley(uv, b, 0.9, 3u);
  let c2 = worley(uv, b * 2, 0.9, 4u);
  let web = max(1.0 - smoothstep(0.0, 0.18, c1.f2 - c1.f1), 0.7 * (1.0 - smoothstep(0.0, 0.15, c2.f2 - c2.f1)));
  let patches = n01(fbm(uv, 3, 3, 5u) * 1.4);
  let foam = clamp(web * 0.6 + patches * 0.55 - 0.15, 0.0, 1.0);

  let col = P[0].rgb * (1.0 + P[1].z * fbm(uv, 8, 2, 6u)) * (0.85 + 0.15 * foam);
  writeOut(gid, col, h, foam);
}
