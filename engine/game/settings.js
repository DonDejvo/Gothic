// Settings of the running game.
//
// Game settings (time of day, walk / fly, fly speed): kept in memory only, for this browser tab. Not part of
// the project and not saved: they survive ▶ Play / ■ Stop, a reload starts from the defaults again.
//
// Graphics settings (performance vs quality): the same for every project. The engine remembers them
// (engine state on the server, see server/api.js); edited on the engine's Settings page; a running game
// reads them every frame, so changes show at once.

/** @type {{ timeOfDay: number, timeSpeed: number, mode: 'walk' | 'fly', flySpeed: number }} */
export const gameSettings = { timeOfDay: 10, timeSpeed: 1, mode: 'walk', flySpeed: 30 };

/**
 * Debug tool > Visualize (memory only, like the game settings): culling switches and debug drawings.
 */
export const debugView = {
  occlusion: true,
  freezeCulling: false,
  showLevels: false,
  showGrid: false,
  flatColors: false,
  showBvh: false,
  showObjectBoxes: false,
  /** debug boxes (BVH nodes, object bounds) only between these distances (m) */
  linesFrom: 0,
  linesTo: 150,
  showMap: false,
};

// Defaults for a phone-sized budget: the world is 2 km across, so 1 km of terrain (fog closing in over its last
// 30%) shows most of it; past 500 m trees are tiny impostors anyway; Half textures = 1/4 of their memory.
export const GRAPHICS_DEFAULTS = Object.freeze({
  renderScale: 2,
  terrainDistance: 1000,
  terrainLod: 1,
  objectDistance: 500,
  impostorScale: 1,
  foliageDistance: 100,
  textureQuality: 1,
  impostorQuality: 0,
});

/** @typedef {typeof GRAPHICS_DEFAULTS} GraphicsSettings */

/**
 * What the settings page shows, in order. `unit` follows the value; `hint` is the small legend.
 * `options` = a choice from fixed values instead of a slider (shown as `labels` when given).
 * @type {{ group: string, key: keyof GraphicsSettings, label: string, min: number, max: number, step: number, unit: string, hint: string, options?: number[], labels?: string[] }[]}
 */
export const GRAPHICS_FIELDS = [
  { group: 'Display', key: 'renderScale', label: 'Render scale', min: 0.25, max: 3, step: 0.25, unit: 'x', hint: 'pixels rendered per CSS pixel, never more than the screen has; higher = sharper, slower' },
  { group: 'Terrain', key: 'terrainDistance', label: 'Render distance', min: 100, max: 3000, step: 50, unit: 'm', hint: 'farther terrain is not drawn; the fog closes in before it' },
  { group: 'Terrain', key: 'terrainLod', label: 'LOD', min: 0.1, max: 4, step: 0.05, unit: '', hint: 'a terrain tile splits into finer tiles when the camera is closer than its size × this' },
  { group: 'Objects', key: 'objectDistance', label: 'Render distance', min: 100, max: 3000, step: 50, unit: 'm', hint: 'trees, rocks etc. farther away are not drawn' },
  { group: 'Objects', key: 'impostorScale', label: 'Impostor distance', min: 0, max: 3, step: 0.05, unit: 'x', hint: "× each model's own distance where its full mesh turns into a flat picture (trees: 120 m); 0 = pictures only" },
  { group: 'Textures', key: 'textureQuality', label: 'Texture quality', min: 0, max: 2, step: 1, unit: '', hint: 'terrain, object, foliage and water textures: half = 1/4 of the memory, quarter = 1/16; applies the next time the world loads', options: [0, 1, 2], labels: ['Full', 'Half', 'Quarter'] },
  { group: 'Textures', key: 'impostorQuality', label: 'Impostor quality', min: 0, max: 1, step: 1, unit: '', hint: 'the far-away tree pictures: half = 1/4 of the memory; applies the next time the world loads', options: [0, 1], labels: ['Full', 'Half'] },
  { group: 'Foliage', key: 'foliageDistance', label: 'Render distance', min: 0, max: 250, step: 10, unit: 'm', hint: 'grass, ferns, flowers: full density up to 15 m, thinner beyond; 0 = none' },
];

/** The current graphics settings (one object, changed in place). */
export const graphics = /** @type {GraphicsSettings} */ ({ ...GRAPHICS_DEFAULTS });

/** Load the remembered graphics settings (no backend, e.g. a built game: the defaults). */
export async function loadGraphics() {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (res.ok) setGraphics((await res.json()).graphics ?? {});
  } catch {
    /* defaults */
  }
  return graphics;
}

/** Replace the values (unknown keys and values out of range are ignored). */
export function setGraphics(values) {
  for (const f of GRAPHICS_FIELDS) {
    const v = Number(values?.[f.key]);
    const ok = f.options ? f.options.includes(v) : Number.isFinite(v);
    /** @type {any} */ (graphics)[f.key] = ok ? Math.min(f.max, Math.max(f.min, v)) : GRAPHICS_DEFAULTS[f.key];
  }
}

let saveTimer = 0;
/** Remember the current graphics settings in the engine (a moment after the last change). */
export function saveGraphics() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    fetch('/api/state', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ graphics }) }).catch((err) => console.warn('graphics settings not saved:', err));
  }, 300);
}

const LOCAL_KEY = 'gothic.graphics';

/**
 * The game page (phones): graphics settings remembered on THIS device (the engine state can only be written from
 * the PC). The values last used here, else the defaults.
 */
export function loadLocalGraphics() {
  setGraphics(GRAPHICS_DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null');
    if (saved) setGraphics({ ...GRAPHICS_DEFAULTS, ...saved });
  } catch {
    /* no storage (private mode): the defaults */
  }
  return graphics;
}

/** Remember the graphics settings on this device (game page). */
export function saveLocalGraphics() {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(graphics));
  } catch {
    /* not remembered */
  }
}
