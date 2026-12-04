// game.pack: all of a built game's assets in one file (server/buildGame.js writes it).
//
//   "GPAK" | u32 version | u32 table length | table (JSON, UTF-8) | padding to 16 bytes | the files' bytes
//   table = { "files": { "assets/world/heightmap.bin": [offset from the start of the data, size], ... } }
//
// The built game page downloads it once (with progress) and then answers the engine's own fetch('/assets/...')
// calls from it (installPackFetch): none of the loaders know about the pack. Without a pack (the editor, the dev
// server) nothing changes: every file is fetched on its own.

export const PACK_MAGIC = 'GPAK';
export const PACK_VERSION = 1;
export const PACK_FILE = 'game.pack';

const TYPES = { json: 'application/json', png: 'image/png', webp: 'image/webp', ktx2: 'image/ktx2' };

/**
 * Download the pack next to the page, if there is one.
 * @param {(loaded: number, total: number) => void} [onProgress]  bytes so far / in all (total 0 = unknown)
 * @returns {Promise<{ data: ArrayBuffer, files: Record<string, [number, number]>, start: number } | null>}  null = no pack
 */
export async function loadPack(onProgress = () => {}) {
  const res = await fetch(PACK_FILE).catch(() => null);
  if (!res || !res.ok || !res.body) return null;
  // the dev server answers unknown paths with a page: no pack there (the files are fetched one by one)
  if ((res.headers.get('content-type') ?? '').includes('text/html')) return null;
  const total = Number(res.headers.get('content-length')) || 0;
  // read it in pieces (progress), into one buffer
  const reader = res.body.getReader();
  let buf = new Uint8Array(total || 64 << 20);
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > buf.length) {
      const bigger = new Uint8Array(Math.max(buf.length * 2, loaded + value.length));
      bigger.set(buf.subarray(0, loaded));
      buf = bigger;
    }
    buf.set(value, loaded);
    loaded += value.length;
    onProgress(loaded, total);
  }
  // (size known and all arrived: the buffer itself, no copy: the pack is the biggest thing in memory while loading)
  const data = loaded === buf.length ? buf.buffer : buf.buffer.slice(0, loaded);
  const view = new DataView(data);
  const magic = String.fromCharCode(...new Uint8Array(data, 0, 4));
  if (magic !== PACK_MAGIC) return null; // something else answered: no pack
  if (view.getUint32(4, true) !== PACK_VERSION) throw new Error(`${PACK_FILE}: unsupported version ${view.getUint32(4, true)}`);
  const tocLen = view.getUint32(8, true);
  const toc = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 12, tocLen)));
  return { data, files: toc.files, start: Math.ceil((12 + tocLen) / 16) * 16 };
}

/**
 * From now on fetch('/assets/...') of a file in the pack is answered from memory; anything else goes to the network
 * as before. Returns a function that undoes it (and lets the pack's memory go).
 * @param {{ data: ArrayBuffer, files: Record<string, [number, number]>, start: number }} pack
 */
export function installPackFetch(pack) {
  const original = globalThis.fetch;
  let p = pack;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    const key = url.pathname.replace(/^\/+/, '');
    const entry = p && url.origin === location.origin ? p.files[key] : undefined;
    if (!entry) return original(input, init);
    const [offset, size] = entry;
    const ext = key.slice(key.lastIndexOf('.') + 1);
    const body = new Uint8Array(p.data, p.start + offset, size);
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'content-length': String(size) } }));
  };
  return () => {
    globalThis.fetch = original;
    p = null;
  };
}
