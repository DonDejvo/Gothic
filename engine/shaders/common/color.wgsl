// Lighting is computed in linear values (light adds up correctly there).
// The screen expects gamma-encoded values, so convert at the very end.
// The exp curve also compresses bright values smoothly instead of clipping them to white.
fn toDisplay(linear: vec3f) -> vec3f {
  let compressed = 1.0 - exp(-linear * 1.2);
  return pow(compressed, vec3f(1.0 / 2.2));
}
