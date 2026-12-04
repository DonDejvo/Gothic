// Loads the placed objects (world/objects.json + .bin) and the models they use (models/models.json +
// .mesh per LOD). See docs/formats.md "world/objects".

import { parseMesh } from './mesh.js';
import { loadTerrainSurface } from '../render/terrainSurface.js';

async function json(url) {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return res.json();
}

async function bytes(url) {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  return res.arrayBuffer();
}

/**
 * @param {GPUDevice} device
 * @param {{ skipMips?: number, impostorSkipMips?: number }} [quality]  graphics "texture / impostor quality": top mip
 *   levels left out of the object textures / impostor atlases
 * @returns {Promise<{ placed: Float32Array, models: import('../render/objectPass.js').ObjectModel[], textures: any, impostors: any } | null>}
 *   null when nothing was exported yet
 */
export async function loadObjects(device, { skipMips = 0, impostorSkipMips = 0 } = {}) {
  const [info, index] = await Promise.all([json('/assets/world/objects.json'), json('/assets/models/models.json')]);
  if (!info || !index || !info.count) return null;
  const buf = await bytes('/assets/world/objects.bin');
  if (!buf) return null;
  const placed = new Float32Array(buf);
  const byId = new Map(index.models.map((m) => [m.id, m]));
  const models = await Promise.all(
    info.models.map(async (id) => {
      const m = byId.get(id);
      if (!m) throw new Error(`objects.json uses model "${id}", which models/models.json does not list`);
      const b = await bytes(`/assets/${m.mesh}`);
      if (!b) throw new Error(`missing ${m.mesh}`);
      return {
        id,
        sphere: m.sphere,
        bounds: m.bounds,
        mesh: parseMesh(b),
        shading: m.shading,
        impostorFrom: m.impostor ? m.impostorFrom : Infinity,
        impostorLayer: 0,
        impostorSphere: m.impostor?.sphere ?? m.sphere,
        impostor: m.impostor,
        collider: m.collider ?? null, // engine/physics/world.js
        spin: m.spin ?? null, // windmill sails' axis (objectPass.js writeModel)
      };
    }),
  );
  // impostor atlases: one layer per model variant (each has its own 9 pictures), loaded like terrain textures
  const files = [];
  for (const m of models) {
    if (!m.impostor) continue;
    let i = files.findIndex((f) => f.color === m.impostor.color);
    if (i < 0) i = files.push(m.impostor) - 1;
    m.impostorLayer = i;
  }
  const impostors = files.length
    ? await loadTerrainSurface(device, {
        size: files[0].width ?? 576,
        height: files[0].height ?? 64,
        tileMeters: 1,
        maxLayers: 256,
        name: 'impostor atlases',
        skipMips: impostorSkipMips,
        layers: files.map((f) => ({ id: f.color, color: '#3a4a30', albedo: f.color, normal: f.normal })),
      })
    : null;
  // object textures (bark, cards, rock): same loader as the terrain's, from models/textures.json
  const texInfo = (await json('/assets/models/textures.json')) ?? { layers: [], size: 4, tileMeters: 1 };
  const textures = await loadTerrainSurface(device, { ...texInfo, maxLayers: 256, name: 'object textures', skipMips });
  return { placed, models, textures, impostors };
}
