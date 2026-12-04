// Generate one texture on the GPU and write its two PNGs + their compressed .ktx2 twins (gen/ktx2.js: what the game
// loads) + manifest entry. Shared by the texture lab
// and the model lab (which generates the textures its models need when they are missing or stale).

import { encodePng } from '../../engine/io/png.js';
import { isStale, recordAsset } from '../../engine/io/manifest.js';
import { generatorTag, textureRecipeInput } from './schemas.js';
import { encodeKtx2, KTX2_VERSION } from '../ktx2.js';

/** The texture's generator tag + the .ktx2 output version (a new one marks every texture Outdated). */
const exportTag = (entry) => `${generatorTag(entry.generator)}+${KTX2_VERSION}`;

/** 'ok' | 'stale' | 'missing' for a textures.json entry, by the manifest. */
export function textureExportStatus(manifest, entry, size) {
  const key = `texture:${entry.id}`;
  if (!manifest.assets[key]) return 'missing';
  return isStale(manifest, key, textureRecipeInput(entry, size), exportTag(entry)) ? 'stale' : 'ok';
}

/**
 * @param {import('./generators.js').TextureGenerator} generator
 * @param {any} entry  textures.json entry
 * @param {number} size
 * @param {any} manifest  updated in place (the caller saves it)
 * @param {(path: string, data: Uint8Array | string) => Promise<void>} save  writes a file of the open project
 * @param {import('./generators.js').GeneratedTexture} [reuse]
 * @returns {Promise<import('./generators.js').GeneratedTexture>}
 */
export async function exportTexture(generator, entry, size, manifest, save, reuse) {
  const tex = generator.generate(entry, size, reuse);
  const { a, b } = await generator.read(tex);
  const files = [`textures/${entry.id}.albedo.png`, `textures/${entry.id}.normal.png`, `textures/${entry.id}.albedo.ktx2`, `textures/${entry.id}.normal.ktx2`];
  await save(`assets/${files[0]}`, await encodePng(size, size, a));
  await save(`assets/${files[1]}`, await encodePng(size, size, b));
  await save(`assets/${files[2]}`, await encodeKtx2(a, size, size));
  await save(`assets/${files[3]}`, await encodeKtx2(b, size, size));
  recordAsset(manifest, `texture:${entry.id}`, { files, recipeInput: textureRecipeInput(entry, size), generator: exportTag(entry) });
  return tex;
}
