// Loads the horizon map (world/horizon.json + .bin, baked by the world editor's Build Lighting, gen/bake/horizon.js):
// .bin = plane A (directions 0..3, RGBA) then plane B (directions 4..7), width * height * 4 bytes each.

/**
 * @param {string} [baseUrl]
 * @returns {Promise<{ width: number, height: number, spacing: number, a: Uint8Array, b: Uint8Array } | null>}  null = not baked yet
 */
export async function loadHorizon(baseUrl = '/assets/') {
  const res = await fetch(`${baseUrl}world/horizon.json`).catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  const info = await res.json();
  const bin = await fetch(`${baseUrl}world/horizon.bin`).catch(() => null);
  if (!bin?.ok) return null;
  const bytes = new Uint8Array(await bin.arrayBuffer());
  const plane = info.width * info.height * 4;
  if (bytes.length < plane * 2) return null;
  return { width: info.width, height: info.height, spacing: info.spacing, a: bytes.subarray(0, plane), b: bytes.subarray(plane, plane * 2) };
}
