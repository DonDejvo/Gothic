// Lighting is computed in linear values (light adds up correctly there).
// The screen expects gamma-encoded values, so convert at the very end.
// The exp curve also compresses bright values smoothly instead of clipping them to white.
// Sun glare (frame.sunDir.w, looking into the sun by day): the whole view a bit brighter and warmer, like eyes / a
// camera facing the sun, with a warm veil of its light. (Needs common/frame.wgsl included before.)
const GLARE_WARM = vec3f(1.0, 0.72, 0.42); // warm orange tint of the glare
fn toDisplay(linear: vec3f) -> vec3f {
  let glare = frame.sunDir.w;
  let lit = linear * (1.0 + 0.12 * glare * GLARE_WARM) + frame.sunColor.rgb * GLARE_WARM * (0.04 * glare);
  let compressed = 1.0 - exp(-lit * 1.2);
  return pow(compressed, vec3f(1.0 / 2.2));
}

// Debug "Grid" (frame.debug.y): triangle edges, the same look on the terrain and in caves. line = 0..1 (1 on an edge).
fn withGrid(color: vec3f, line: f32) -> vec3f {
  return mix(color, vec3f(1.0, 0.85, 0.3), line * 0.8); // bright: visible in dark caves too
}
