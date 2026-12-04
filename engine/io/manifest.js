// Asset manifest + recipe hashing. See docs/formats.md section 6.

/**
 * @typedef {object} ManifestEntry
 * @property {string[]} files       paths relative to the project's assets/
 * @property {string} recipeHash
 * @property {string} generator     "name@version"
 * @property {string} time          ISO date
 */

/** @returns {{ format: 'gothic-manifest', version: 1, assets: Record<string, ManifestEntry> }} */
export function emptyManifest() {
  return { format: 'gothic-manifest', version: 1, assets: {} };
}

/**
 * JSON with object keys sorted, so {a:1,b:2} and {b:2,a:1} give the same text (and hash).
 * @param {unknown} value
 */
export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/**
 * Short hash of any JSON-like value (64-bit FNV-1a, hex). Not cryptographic: only detects changes.
 * @param {unknown} value
 */
export function recipeHash(value) {
  const text = stableStringify(value);
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * @param {ReturnType<typeof emptyManifest>} manifest
 * @param {string} key          "<kind>:<id>"
 * @param {unknown} recipeInput everything the asset is generated from
 * @param {string} generator    "name@version"
 */
export function isStale(manifest, key, recipeInput, generator) {
  const e = manifest.assets[key];
  return !e || e.generator !== generator || e.recipeHash !== recipeHash(recipeInput);
}

/**
 * @param {ReturnType<typeof emptyManifest>} manifest
 * @param {string} key
 * @param {{ files: string[], recipeInput: unknown, generator: string, time?: string }} info
 */
export function recordAsset(manifest, key, { files, recipeInput, generator, time }) {
  manifest.assets[key] = {
    files,
    recipeHash: recipeHash(recipeInput),
    generator,
    time: time ?? new Date().toISOString(),
  };
}
