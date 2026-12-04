// Lists every texture and buffer the device creates, for the debug tool (sizes, flags, preview), and lets a
// group of them be destroyed at once (the game destroys everything it created when it is unloaded).
//
// How: createTexture / createBuffer of the device are wrapped. Each new resource gets an entry with its
// description and the current OWNER (a name like "game"; `setOwner` before creating things). destroy() removes
// the entry. Entries hold the resource with a normal (strong) reference: code often keeps only a view or a bind
// group and drops the texture object itself; with a weak reference the browser could then collect that object
// and the texture vanished from the list although the GPU still had it (the bind group keeps it alive there).
// So everything the engine creates must be destroyed when no longer needed: a forgotten one stays in the list
// (and in memory), which is exactly what this tool is for.

/**
 * @typedef {object} TrackedResource
 * @property {number} id
 * @property {'texture' | 'buffer'} kind
 * @property {string} label
 * @property {string} owner
 * @property {number} bytes     estimated memory (textures: all mips and layers, no compression)
 * @property {string} usage     usage flags as names
 * @property {{ deref: () => (GPUTexture | GPUBuffer | undefined) }} ref
 * @property {string} [format]
 * @property {number[]} [size]  width, height, depth or layers
 * @property {number} [mips]
 * @property {string} [dimension]
 */

/** @type {Map<number, TrackedResource>} */
const entries = new Map();
let nextId = 1;
let owner = 'engine';

/** Resources created from now on belong to `name` (until the next call). Returns the previous owner. */
export function setOwner(name) {
  const prev = owner;
  owner = name;
  return prev;
}

/** Live tracked resources, newest last. */
export function listResources() {
  const out = [];
  for (const e of entries.values()) if (e.ref.deref()) out.push(e);
  return out;
}

/** Destroy every resource created while `name` was the owner. */
export function destroyOwned(name) {
  for (const e of [...entries.values()]) if (e.owner === name) e.ref.deref()?.destroy();
}

/** @param {GPUDevice} device */
export function trackResources(device) {
  const createTexture = device.createTexture.bind(device);
  const createBuffer = device.createBuffer.bind(device);

  device.createTexture = (desc) => {
    const tex = createTexture(desc);
    const s = sizeOf(desc.size);
    const mips = desc.mipLevelCount ?? 1;
    const dimension = desc.dimension ?? '2d';
    let bytes = 0;
    for (let m = 0; m < mips; m++) {
      const w = Math.max(1, s[0] >> m);
      const h = Math.max(1, s[1] >> m);
      const d = dimension === '3d' ? Math.max(1, s[2] >> m) : s[2];
      bytes += w * h * d * bytesPerTexel(desc.format);
    }
    add(tex, { kind: 'texture', label: desc.label ?? '', bytes: bytes * (desc.sampleCount ?? 1), usage: flagNames(desc.usage, GPUTextureUsage), format: desc.format, size: s, mips, dimension });
    return tex;
  };

  device.createBuffer = (desc) => {
    const buf = createBuffer(desc);
    add(buf, { kind: 'buffer', label: desc.label ?? '', bytes: desc.size, usage: flagNames(desc.usage, GPUBufferUsage) });
    return buf;
  };
}

function add(resource, info) {
  const id = nextId++;
  if (!info.label) info.label = `unnamed (${caller()})`;
  entries.set(id, { id, owner, ref: { deref: () => resource }, ...info });
  const destroy = resource.destroy.bind(resource);
  resource.destroy = () => {
    entries.delete(id);
    destroy();
  };
}

/** Where the code that created a resource is ("objectPass.js:353"), for resources without a label. */
function caller() {
  const lines = (new Error().stack ?? '').split('\n').slice(1);
  const frame = lines.find((l) => !l.includes('tracker.js')) ?? '';
  const m = frame.match(/([^/\\()]+\.js)(?:\?[^:]*)?:(\d+)/);
  return m ? `${m[1]}:${m[2]}` : 'unknown';
}

/** @param {GPUExtent3D} size */
function sizeOf(size) {
  if (Array.isArray(size) || ArrayBuffer.isView(size)) return [size[0] ?? 1, size[1] ?? 1, size[2] ?? 1];
  const s = /** @type {GPUExtent3DDict} */ (size);
  return [s.width, s.height ?? 1, s.depthOrArrayLayers ?? 1];
}

function flagNames(value, flags) {
  return Object.entries(flags)
    .filter(([, bit]) => (value & bit) !== 0)
    .map(([name]) => name)
    .join(' | ');
}

/** bytes per texel of the formats the engine uses (block-compressed formats: per 4x4 block / 16) */
export function bytesPerTexel(format) {
  if (/^(r8|stencil8)/.test(format)) return 1;
  if (/^(rg8|r16|depth16)/.test(format)) return 2;
  if (/^(rgba8|bgra8|rg16|r32|depth32float$|depth24|rgb10a2|rg11b10|rgb9e5)/.test(format)) return 4;
  if (/^(rgba16|rg32|depth32float-stencil8)/.test(format)) return 8;
  if (/^rgba32/.test(format)) return 16;
  if (/^(bc1|bc4|etc2-rgb8|eac-r11)/.test(format)) return 0.5;
  return 1; // other compressed formats: 1 byte per texel
}
