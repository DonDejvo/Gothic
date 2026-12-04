// Parameter definitions of every texture generator. Pure data: used by the validator, the
// texture lab UI (one control per parameter) and the generator (defaults + packing).
//
// Bump a generator's `version` whenever its output changes for the same parameters:
// every texture made by it then shows up as stale.

const color = (d) => ({ type: 'color', default: d });
const num = (d, min, max, step = 0.01) => ({ type: 'number', default: d, min, max, step });
const choice = (d, options) => ({ type: 'choice', default: d, options });
const seed = { type: 'seed', default: 1 };

export const DEBRIS = ['none', 'needles', 'leaves', 'pebbles', 'cracks', 'ruts', 'puddles', 'furrows'];
export const BARK_STYLES = ['plates', 'furrows', 'birch', 'smooth'];
export const CARD_SHAPES = ['needles', 'leaves', 'fern', 'reeds', 'grass', 'flowers', 'wheat'];

/** Generators whose textures have alpha (cut-outs, not tiling): A.a = coverage instead of height. */
export const ALPHA_GENERATORS = new Set(['card']);

/** @type {Record<string, { version: number, about: string, params: Record<string, any> }>} */
export const SCHEMAS = {
  grass: {
    version: 1,
    about: 'Grass seen from above: layers of short blades over soil.',
    params: {
      seed,
      baseColor: color('#5b7a34'),
      colorVariation: num(0.15, 0, 0.5),
      density: num(0.8, 0, 1),
      dryness: num(0.15, 0, 1),
      bladeLength: num(0.035, 0.01, 0.08, 0.001),
      bladeWidth: num(0.004, 0.001, 0.012, 0.0005),
      soilColor: color('#3b3020'),
      bumpiness: num(6, 0, 20, 0.5),
    },
  },
  soil: {
    version: 2,
    about: 'Ground: dirt, forest floor, mud, sand, fields. Debris adds needles, leaves, pebbles, cracks, wheel ruts, puddles or plowed furrows (8 per texture, along v).',
    params: {
      seed,
      baseColor: color('#5a4630'),
      colorVariation: num(0.15, 0, 0.5),
      debris: choice('none', DEBRIS),
      debrisAmount: num(0.3, 0, 1),
      moss: num(0, 0, 1),
      mossColor: color('#4a5a2a'),
      wetness: num(0, 0, 1),
      bumpiness: num(4, 0, 20, 0.5),
    },
  },
  stones: {
    version: 1,
    about: 'Packed stones with gaps: stony paths, scree, cave floor.',
    params: {
      seed,
      baseColor: color('#7a6e5e'),
      colorVariation: num(0.2, 0, 0.5),
      stoneSize: num(0.08, 0.02, 0.3, 0.005),
      stoneDensity: num(0.6, 0, 1),
      gapColor: color('#5a4a38'),
      bumpiness: num(8, 0, 20, 0.5),
    },
  },
  rock: {
    version: 1,
    about: 'Rock faces: ridged noise, cracks, optional layers (strata), moss and wetness.',
    params: {
      seed,
      baseColor: color('#7a7670'),
      colorVariation: num(0.15, 0, 0.5),
      crackDensity: num(0.4, 0, 1),
      layering: num(0.1, 0, 1),
      moss: num(0, 0, 1),
      mossColor: color('#4f5a30'),
      wetness: num(0, 0, 1),
      bumpiness: num(10, 0, 20, 0.5),
    },
  },
  bark: {
    version: 3,
    about: 'Tree bark (u = around the trunk, v = along it; tiles): plates (pine), furrows (oak), birch, smooth (dead wood).',
    params: {
      seed,
      style: choice('plates', BARK_STYLES),
      baseColor: color('#5a4232'),
      colorVariation: num(0.15, 0, 0.5),
      crackColor: color('#2a1e16'),
      columns: num(6, 1, 24, 1),
      stretch: num(3, 1, 8, 0.1),
      depth: num(0.4, 0, 1),
      lichen: num(0.1, 0, 1),
      lichenColor: color('#7a8060'),
      bumpiness: num(8, 0, 20, 0.5),
    },
  },
  card: {
    version: 4,
    about: 'Cut-out cards for crowns and plants (alpha, no tiling): needle tufts, leaf clusters, fern fronds, reeds, grass, flowers, wheat (accent = ear color). Attach point = bottom middle.',
    params: {
      seed,
      shape: choice('needles', CARD_SHAPES),
      baseColor: color('#2f4a24'),
      colorVariation: num(0.15, 0, 0.5),
      stemColor: color('#4a3626'),
      accentColor: color('#5a3a20'),
      count: num(0.6, 0, 1),
      size: num(0.25, 0.05, 0.6),
      spread: num(0.6, 0, 1),
      bend: num(0.3, 0, 1),
      dryness: num(0.05, 0, 1),
      bumpiness: num(4, 0, 20, 0.5),
    },
  },
  cap: {
    version: 1,
    about: 'Mushroom caps (u = around, tiles; v = from the top center to the rim): base color with radial streaks, optional round spots, darker rim.',
    params: {
      seed,
      baseColor: color('#5a3c24'),
      colorVariation: num(0.15, 0, 0.5),
      spotColor: color('#d8d0c0'),
      spots: num(0, 0, 1),
      spotCells: num(10, 2, 30, 1),
      spotSize: num(0.5, 0.1, 0.9),
      rimColor: color('#2e2016'),
      bumpiness: num(4, 0, 20, 0.5),
    },
  },
  water: {
    version: 2,
    about: 'Water surface detail for lakes and rivers (tiles): ripple normals + a foam pattern (stored in the roughness channel). Use "use": "water".',
    params: {
      seed,
      ripples: num(8, 2, 24, 1),
      choppiness: num(0.4, 0, 1),
      bubbles: num(14, 4, 40, 1),
      foamColor: color('#e8ece6'),
      colorVariation: num(0.05, 0, 0.5),
      bumpiness: num(16, 0, 20, 0.5), // ripples are gentle slopes: they need a strong normal map
    },
  },
  planks: {
    version: 1,
    about: 'Wooden boards (walls, floors, fences, furniture, beams). Tiles. Boards run along u, stacked along v; pieces joined at staggered places.',
    params: {
      seed,
      baseColor: color('#7a5a3c'),
      colorVariation: num(0.12, 0, 0.5),
      boards: num(4, 1, 16, 1),
      joints: num(1, 1, 4, 1),
      grain: num(0.6, 0, 1),
      knots: num(0.4, 0, 1),
      weathering: num(0.3, 0, 1),
      weatherColor: color('#8a8478'),
      gapColor: color('#1e1610'),
      bumpiness: num(8, 0, 20, 0.5),
    },
  },
  thatch: {
    version: 1,
    about: 'Straw: thatched roofs, straw bales. Tiles. Rows of straw along v (each overlapping the one below), strands running down.',
    params: {
      seed,
      baseColor: color('#b09858'),
      colorVariation: num(0.2, 0, 0.5),
      rows: num(6, 1, 16, 1),
      strands: num(90, 16, 256, 1),
      age: num(0.3, 0, 1),
      darkColor: color('#5a5040'),
      bumpiness: num(10, 0, 20, 0.5),
    },
  },
  cloth: {
    version: 1,
    about: 'Woven cloth: grain sacks (coarse burlap), bed linen (fine). Tiles.',
    params: {
      seed,
      baseColor: color('#a8906a'),
      colorVariation: num(0.1, 0, 0.5),
      threads: num(48, 8, 128, 1),
      coarseness: num(0.5, 0, 1),
      stains: num(0.2, 0, 1),
      stainColor: color('#5a4a34'),
      bumpiness: num(6, 0, 20, 0.5),
    },
  },
  plaster: {
    version: 1,
    about: 'Daub / plaster walls between timber frames. Tiles. Lumpy clay, hairline cracks, straw bits, dirty patches.',
    params: {
      seed,
      baseColor: color('#c8b898'),
      colorVariation: num(0.15, 0, 0.5),
      lumps: num(0.5, 0, 1),
      cracks: num(0.3, 0, 1),
      straw: num(0.3, 0, 1),
      strawColor: color('#b09858'),
      dirt: num(0.3, 0, 1),
      dirtColor: color('#6a5a44'),
      bumpiness: num(6, 0, 20, 0.5),
    },
  },
  rings: {
    version: 1,
    about: 'Cut wood seen end-on (stump tops, log ends): growth rings, drying cracks, bark rim.',
    params: {
      seed,
      woodColor: color('#a08060'),
      colorVariation: num(0.1, 0, 0.5),
      ringColor: color('#6a4a30'),
      rings: num(14, 3, 40, 1),
      cracks: num(0.4, 0, 1),
      rim: num(0.08, 0, 0.3),
      barkColor: color('#4a3626'),
      bumpiness: num(4, 0, 20, 0.5),
    },
  },
};

/** "grass@1": stored in the manifest so a generator change marks its textures stale. */
export function generatorTag(name) {
  return `${name}@${SCHEMAS[name].version}`;
}

/** Parameters with defaults filled in for anything the recipe leaves out. */
export function resolveParams(generator, params) {
  const schema = SCHEMAS[generator];
  if (!schema) throw new Error(`unknown generator "${generator}"`);
  const out = {};
  for (const [key, def] of Object.entries(schema.params)) out[key] = params?.[key] ?? def.default;
  return out;
}

/** Everything a texture's output depends on: changing any of it makes the exported texture stale. */
export function textureRecipeInput(entry, size) {
  return { size, generator: entry.generator, params: resolveParams(entry.generator, entry.params) };
}

/**
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkParams(generator, params, at) {
  const errors = [];
  const warnings = [];
  const schema = SCHEMAS[generator];
  if (!schema) return { errors: [`${at}: unknown generator "${generator}"`], warnings };
  for (const [key, value] of Object.entries(params ?? {})) {
    const def = schema.params[key];
    if (!def) {
      warnings.push(`${at}: parameter "${key}" is not used by generator "${generator}"`);
      continue;
    }
    if (def.type === 'seed' && !(Number.isInteger(value) && value >= 0)) errors.push(`${at}: ${key} must be an integer >= 0`);
    if (def.type === 'color' && !/^#[0-9a-fA-F]{6}$/.test(value)) errors.push(`${at}: ${key} must be "#rrggbb"`);
    if (def.type === 'choice' && !def.options.includes(value)) errors.push(`${at}: ${key} must be one of ${def.options.join(', ')}`);
    if (def.type === 'number' && !(typeof value === 'number' && value >= def.min && value <= def.max)) {
      errors.push(`${at}: ${key} must be a number in ${def.min}..${def.max}`);
    }
  }
  if (!Number.isInteger(params?.seed)) errors.push(`${at}: params.seed is required`);
  return { errors, warnings };
}

/** "#rrggbb" -> [r, g, b] in 0..1 (still sRGB-encoded, like the stored albedo). */
export function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
