// Cut wood seen end-on (stump tops, log ends): a disc of growth rings with a bark rim.
// The disc fills the texture (center = middle); outside it is bark color (never seen).
// P[0] = woodColor.rgb, colorVariation
// P[1] = rings (count from center to rim), cracks, rim (bark thickness, fraction of the radius), 0
// P[2] = ringColor.rgb
// P[3] = barkColor.rgb

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let p = (uv - 0.5) * 2.0;
  let wob = fbm(uv, 4, 3, 1u) * 0.06;
  let r = length(p) + wob;
  let ang = atan2(p.y, p.x);
  let grain = n01(fbm(uv, 48, 2, 2u));

  let ringPos = r * P[1].x;
  let ring = smoothstep(0.75, 1.0, fract(ringPos)) ; // dark late-wood at the end of each ring
  var col = P[0].rgb * (1.0 + P[0].w * fbm(uv, 6, 3, 3u));
  col = mix(col, P[2].rgb, ring * 0.7);
  var h = 0.6 - 0.08 * ring;

  // radial drying cracks from the center
  let spoke = abs(fract(ang / 6.2831853 * 7.0 + fbm(uv, 3, 2, 4u) * 0.3) - 0.5);
  let crack = (1.0 - smoothstep(0.0, 0.03, spoke)) * smoothstep(0.1, 0.4, r) * step(0.5, rnd(u32(floor(ang / 6.2831853 * 7.0 + 7.0)), 0u, 5u)) * P[1].y;
  col *= 1.0 - crack * 0.7;
  h -= crack * 0.3;

  // bark rim
  let rim = smoothstep(1.0 - P[1].z - 0.02, 1.0 - P[1].z, r);
  col = mix(col, P[3].rgb * (0.8 + 0.4 * grain), rim);
  h = mix(h, 0.75 + 0.15 * grain, rim);
  col *= 0.92 + 0.16 * grain;
  writeOut(gid, col, h, 0.8);
}
