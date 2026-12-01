// Baking static lights (world.json -> lights): their light is computed once in the world editor and
// stored (terrain: light map patches in world/lights.json; caves: per vertex in the .mesh), so the
// game pays nothing per light. No shadows yet: light = color * intensity * N.L * falloff.
// The falloff must match engine/shaders/common/lighting.wgsl (lightFalloff).

/** Stored values go up to this; 8-bit storage is sqrt(value / BAKED_MAX) for precision in the dark. */
export const BAKED_MAX = 4;
/** Terrain light map: one texel every 2 m (same grid as the splat map). */
export const LIGHTMAP_SPACING = 2;

export function lightFalloff(d, range) {
  const x = Math.min(1, Math.max(0, 1 - (d * d) / (range * range)));
  return (x * x) / (1 + 0.02 * d * d);
}

export function encodeBaked(v) {
  return Math.round(Math.sqrt(Math.min(1, Math.max(0, v / BAKED_MAX))) * 255);
}

export function decodeBaked(byte) {
  const s = byte / 255;
  return s * s * BAKED_MAX;
}

/** "#rrggbb" (sRGB, as picked in the editor) -> linear rgb for lighting math. */
export function hexToLinear(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => (c / 255) ** 2.2);
}

/**
 * @typedef {{ id: string, p: number[], color: string, intensity: number, range: number }} StaticLight
 */

/** Light arriving at point (x, y, z) with surface normal n, summed over all lights (linear rgb). */
export function lightAt(lights, x, y, z, nx, ny, nz) {
  const out = [0, 0, 0];
  for (const l of lights) {
    const dx = l.p[0] - x;
    const dy = l.p[1] - y;
    const dz = l.p[2] - z;
    const d = Math.hypot(dx, dy, dz);
    if (d >= l.range) continue;
    const ndl = Math.max(0, (dx * nx + dy * ny + dz * nz) / Math.max(d, 1e-3));
    const k = l.intensity * ndl * lightFalloff(d, l.range);
    if (k <= 0) continue;
    const c = l.linear ?? hexToLinear(l.color);
    out[0] += c[0] * k;
    out[1] += c[1] * k;
    out[2] += c[2] * k;
  }
  return out;
}

/**
 * Terrain light map patches: one box per light (texels within its range), overlapping boxes merged,
 * each box filled with the summed light of all lights on the terrain surface.
 * @param {StaticLight[]} lights
 * @param {{ sample: (x: number, z: number) => number }} heightmap
 * @param {number} size  light map texels per side (1025 for a 2049 heightmap)
 * @returns {{ x0: number, z0: number, w: number, h: number, data: Uint8Array }[]}  data = RGBA bytes
 */
export function bakeTerrain(lights, heightmap, size) {
  const S = LIGHTMAP_SPACING;
  const prepared = lights.map((l) => ({ ...l, linear: hexToLinear(l.color) }));
  // boxes in texel coordinates [i0, j0, i1, j1] (inclusive), clipped to the map
  let boxes = prepared.map((l) => [
    Math.max(0, Math.floor((l.p[0] - l.range) / S)),
    Math.max(0, Math.floor((l.p[2] - l.range) / S)),
    Math.min(size - 1, Math.ceil((l.p[0] + l.range) / S)),
    Math.min(size - 1, Math.ceil((l.p[2] + l.range) / S)),
  ]).filter((b) => b[0] <= b[2] && b[1] <= b[3]);
  // merge overlapping boxes until none overlap (each texel then belongs to exactly one patch)
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a];
        const B = boxes[b];
        if (A[0] <= B[2] && B[0] <= A[2] && A[1] <= B[3] && B[1] <= A[3]) {
          boxes[a] = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
          boxes.splice(b, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return boxes.map(([i0, j0, i1, j1]) => {
    const w = i1 - i0 + 1;
    const h = j1 - j0 + 1;
    const data = new Uint8Array(w * h * 4);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const x = (i0 + i) * S;
        const z = (j0 + j) * S;
        const y = heightmap.sample(x, z);
        // surface normal from the slope over 1 m on each side
        const dx = (heightmap.sample(x + 1, z) - heightmap.sample(x - 1, z)) / 2;
        const dz = (heightmap.sample(x, z + 1) - heightmap.sample(x, z - 1)) / 2;
        const nl = Math.hypot(dx, 1, dz);
        const c = lightAt(prepared, x, y, z, -dx / nl, 1 / nl, -dz / nl);
        const o = (j * w + i) * 4;
        data[o] = encodeBaked(c[0]);
        data[o + 1] = encodeBaked(c[1]);
        data[o + 2] = encodeBaked(c[2]);
        data[o + 3] = 255;
      }
    }
    return { x0: i0, z0: j0, w, h, data };
  });
}

/**
 * Bake into mesh vertices: position (3 floats at byte 0) and normal (snorm8 at byte 12) are read,
 * the light goes into 4 bytes at `offset`.
 * @param {import('../../engine/io/mesh.js').MeshData} mesh
 * @param {StaticLight[]} lights
 * @param {number} offset  byte offset of the baked light inside a vertex
 */
export function bakeVertices(mesh, lights, offset) {
  const prepared = lights.map((l) => ({ ...l, linear: hexToLinear(l.color) }));
  const bytes = mesh.vertexData;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stride = mesh.vertexStride;
  for (let v = 0; v < mesh.vertexCount; v++) {
    const o = v * stride;
    const x = view.getFloat32(o, true);
    const y = view.getFloat32(o + 4, true);
    const z = view.getFloat32(o + 8, true);
    const c = lightAt(prepared, x, y, z, view.getInt8(o + 12) / 127, view.getInt8(o + 13) / 127, view.getInt8(o + 14) / 127);
    bytes[o + offset] = encodeBaked(c[0]);
    bytes[o + offset + 1] = encodeBaked(c[1]);
    bytes[o + offset + 2] = encodeBaked(c[2]);
    bytes[o + offset + 3] = 255;
  }
}
