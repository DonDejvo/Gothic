// Loading and saving content/ files from the tools (through the dev server, see tools/vite-save-plugin.js).

/** @param {string} url  e.g. '/recipes/textures.json' */
export async function loadJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`cannot load ${url} (${res.status})`);
  return res.json();
}

/** Like loadJson, but returns `fallback` when the file doesn't exist yet. */
export async function loadJsonOr(url, fallback) {
  const res = await fetch(url, { cache: 'no-store' });
  if (res.status === 404) return fallback;
  if (!res.ok) throw new Error(`cannot load ${url} (${res.status})`);
  // Vite answers unknown paths with index.html; treat non-JSON as missing
  if (!(res.headers.get('content-type') ?? '').includes('json')) return fallback;
  return res.json();
}

/** @returns {Promise<Uint8Array | null>} null when missing */
export async function loadBytes(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) return null;
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * @param {string} path  relative to content/, e.g. 'assets/textures/grass_meadow.albedo.png'
 * @param {string | Uint8Array} data
 */
export async function saveFile(path, data) {
  const res = await fetch(`/__save?path=${encodeURIComponent(path)}`, { method: 'POST', body: data });
  if (!res.ok) throw new Error(`saving ${path} failed: ${await res.text()}`);
}
