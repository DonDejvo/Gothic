// Loads the water (world/water.json + world/water.mesh, made by the world editor's Build geometry) and its
// ripple/foam texture (texture lab, `use: "water"`). See docs/formats.md "world/water".

import { parseMesh } from './mesh.js';
import { loadTerrainSurface } from '../render/terrainSurface.js';

/**
 * @param {GPUDevice} device
 * @param {string} [baseUrl]
 * @param {number} [skipMips]  graphics "texture quality": top mip levels left out
 * @returns {Promise<{ mesh: import('./mesh.js').MeshData | null, surface: import('../render/terrainSurface.js').TerrainSurface } | null>}
 *   null when the world has no water file yet
 */
export async function loadWater(device, baseUrl = '/assets/', skipMips = 0) {
  const res = await fetch(`${baseUrl}world/water.json`).catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  const info = await res.json();
  let mesh = null;
  if (info.mesh) {
    const m = await fetch(baseUrl + info.mesh).catch(() => null);
    if (m?.ok) mesh = parseMesh(await m.arrayBuffer());
  }
  const surface = await loadTerrainSurface(device, { name: 'water', size: info.textureSize ?? 512, tileMeters: 1, skipMips, layers: [{ id: info.texture, color: '#d8dcd4', albedo: `textures/${info.texture}.albedo.png`, normal: `textures/${info.texture}.normal.png` }] }, baseUrl);
  return { mesh, surface };
}
