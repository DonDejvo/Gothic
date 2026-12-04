// Lighting is computed in linear values (light adds up correctly there).
// The screen expects gamma-encoded values, so convert at the very end.
// The exp curve also compresses bright values smoothly instead of clipping them to white.
fn toDisplay(linear: vec3f) -> vec3f {
  let compressed = 1.0 - exp(-linear * 1.2);
  return pow(compressed, vec3f(1.0 / 2.2));
}

// Debug "Grid" (frame.debug.y): triangle edges, the same look on the terrain and in caves. line = 0..1 (1 on an edge).
fn withGrid(color: vec3f, line: f32) -> vec3f {
  return mix(color, vec3f(1.0, 0.85, 0.3), line * 0.8); // bright: visible in dark caves too
}
