// Parameter definitions of every model generator (like gen/materials/schemas.js for textures).
// Pure data: used by the validator, the model lab UI and the generators (defaults).
// Bump a generator's `version` whenever its output changes for the same parameters.

import { buildTree } from './tree.js';
import { buildRock } from './rock.js';
import { buildWood } from './wood.js';
import { buildPlant } from './plant.js';
import { buildMushroom } from './mushroom.js';
import { buildRoots } from './roots.js';
import { buildBuilding } from './building.js';
import { buildFence, buildFurniture, buildProp } from './farm.js';
import { clusterOrder } from './clusters.js';
import { buildCollider, COLLIDER_TYPES } from './collider.js';
import { DETAIL_PARAM } from './detail.js';
import { FLAG_SPIN } from './meshBuilder.js';

const num = (d, min, max, step = 0.01, about) => ({ type: 'number', default: d, min, max, step, about });
const tex = (d, about) => ({ type: 'texture', default: d, about });
const choice = (d, options) => ({ type: 'choice', default: d, options });
const seed = { type: 'seed', default: 1 };

/** @type {Record<string, { version: number, about: string, build: Function, params: Record<string, any> }>} */
export const MODEL_SCHEMAS = {
  tree: {
    version: 3, // 3: triangles from the shared detail rule (detail.js), `sides` removed
    about: 'Trunk -> branches -> twigs -> foliage cards. Pines: branches only high up; spruces: from the ground, drooping; broadleaf: wide forked crown; dead: no cards, broken branches.',
    build: buildTree,
    params: {
      seed,
      detail: DETAIL_PARAM,
      height: num(16, 2, 40, 0.5, 'meters'),
      trunkRadius: num(0.3, 0.05, 1.5, 0.01, 'meters at the bottom'),
      trunkTaper: num(0.25, 0.05, 1, 0.01, 'top radius / bottom radius'),
      flare: num(0.4, 0, 2, 0.05, 'extra width right at the roots'),
      lean: num(0.6, 0, 4, 0.05, 'meters the top is off-center'),
      gnarl: num(0.15, 0, 2, 0.01, 'meters of wobble along the trunk'),
      barkTexture: tex('bark_pine'),
      barkTile: num(1.2, 0.2, 5, 0.1, 'meters per bark texture repeat'),
      branchCount: num(14, 0, 60, 1),
      whorl: num(1, 1, 8, 1, 'branches per ring (conifers 4-6, 1 = spiral)'),
      branchStart: num(0.55, 0, 1, 0.01, 'lowest branch, fraction of the height'),
      branchEnd: num(0.95, 0, 1, 0.01, 'highest branch'),
      branchAngle: num(70, 0, 150, 1, 'degrees from vertical at the bottom of the crown'),
      branchAngleTop: num(45, 0, 150, 1, 'degrees from vertical at the top'),
      angleJitter: num(10, 0, 45, 1, 'degrees'),
      branchLength: num(4, 0.2, 15, 0.1, 'meters at the bottom of the crown'),
      branchLengthTop: num(1.5, 0.1, 15, 0.1, 'meters at the top'),
      lengthCurve: num(1, 0.2, 4, 0.05, 'how fast length goes from bottom to top value'),
      branchRadius: num(0.35, 0.05, 1, 0.01, 'branch radius / trunk radius there'),
      branchWobble: num(0.15, 0, 1, 0.01),
      droop: num(0.3, -1, 2, 0.05, 'branches bend down (negative = up)'),
      upCurve: num(0, 0, 2, 0.05, 'tips curve back up (spruce)'),
      broken: num(0, 0, 1, 0.01, 'share of short broken branches'),
      twigCount: num(0, 0, 20, 1, 'side twigs per branch (0 = cards on the branches)'),
      twigStart: num(0.3, 0, 1, 0.01),
      twigAngle: num(50, 0, 90, 1, 'degrees'),
      twigLength: num(0.35, 0.05, 1, 0.01, 'fraction of the branch length'),
      cardTexture: tex('card_needles_pine', 'empty = no foliage'),
      cardSize: num(1.6, 0.2, 6, 0.05, 'meters'),
      cardDensity: num(2.5, 0, 12, 0.1, 'cards per meter of foliage-bearing branch'),
      foliageStart: num(0.4, 0, 1, 0.01, 'cards from this fraction of each branch to its tip'),
      foliageOnBranches: num(0, 0, 1, 1, '1 = also cards on branches that have twigs'),
      cardLift: num(0.4, -1, 2, 0.05, 'cards point up this much more than their branch'),
      topCards: num(4, 0, 16, 1, 'cards around the very top'),
    },
  },
  rock: {
    version: 3, // 3: subdivisions from the detail rule
    about: 'Boulders and rock chunks: noisy squashed sphere, flat bottom, optional facets. Textured from three sides (triplanar).',
    build: buildRock,
    params: {
      seed,
      detail: DETAIL_PARAM,
      size: num(2.5, 0.2, 20, 0.1, 'meters across'),
      squash: num(0.65, 0.1, 2, 0.01, 'height / width'),
      stretch: num(1.2, 0.3, 3, 0.01, 'length along x / width'),
      roughness: num(0.3, 0, 1, 0.01),
      bumpScale: num(1, 0.2, 4, 0.05, 'size of the bumps relative to the rock'),
      facets: num(0.3, 0, 1, 0.01, '0 = smooth, 1 = flat faces and edges'),
      flatBottom: num(0.5, 0, 1, 0.01),
      sink: num(0.15, 0, 0.8, 0.01, 'how deep it sits in the ground'),
      texture: tex('rock_grey'),
      tileMeters: num(2, 0.2, 10, 0.1, 'meters per texture repeat'),
    },
  },
  wood: {
    version: 3, // 3: sides / path points from the detail rule
    about: 'Dead wood on the ground: stumps (with roots) and fallen logs (with branch stubs), cut ends show growth rings.',
    build: buildWood,
    params: {
      seed,
      detail: DETAIL_PARAM,
      kind: choice('stump', ['stump', 'log']),
      length: num(0.6, 0.1, 20, 0.05, 'stump height / log length, meters'),
      radius: num(0.35, 0.05, 1.5, 0.01, 'meters'),
      flare: num(0.5, 0, 2, 0.05, 'stump: wider at the bottom'),
      roots: num(5, 0, 10, 1, 'stump: roots'),
      bend: num(0.3, 0, 2, 0.05, 'log: meters of bend'),
      stubs: num(4, 0, 12, 1, 'log: broken branch stubs'),
      barkTexture: tex('bark_pine'),
      cutTexture: tex('wood_cut'),
      barkTile: num(1, 0.2, 5, 0.1),
    },
  },
  plant: {
    version: 2,
    about: 'Plants made of cards only: bush (dome of cards), fern (fronds leaning out), clump (reeds, grass tufts, flowers).',
    build: buildPlant,
    params: {
      seed,
      detail: DETAIL_PARAM,
      style: choice('clump', ['bush', 'fern', 'clump']),
      cardTexture: tex('card_fern'),
      count: num(8, 2, 40, 1, 'cards'),
      cardSize: num(1, 0.1, 4, 0.05, 'meters'),
      aspect: num(1, 0.3, 3, 0.05, 'clump: card height / width'),
      height: num(1, 0.1, 5, 0.05, 'meters (wind, shading)'),
      radius: num(0.5, 0, 4, 0.05, 'meters'),
      tilt: num(45, 0, 85, 1, 'degrees from vertical (fern: lean of the fronds; clump: random lean)'),
    },
  },
  mushroom: {
    version: 4, // 4: cap points / rings, stem from the detail rule; 2: stem reaches into the cap, underside overlaps the stem (no gap); 3: underside faces down
    about: 'Mushrooms: stem + domed cap (curled rim, dark underside), alone or in a cluster around the biggest one.',
    build: buildMushroom,
    params: {
      seed,
      detail: DETAIL_PARAM,
      count: num(1, 1, 12, 1, 'mushrooms in the cluster'),
      spread: num(0.2, 0, 3, 0.01, 'meters: cluster radius'),
      sizeVariation: num(0.5, 0, 0.9, 0.01, 'how much smaller the others are than the first'),
      capRadius: num(0.08, 0.01, 2, 0.005, 'meters'),
      capHeight: num(0.05, 0.005, 1.5, 0.005, 'meters: dome height'),
      stemHeight: num(0.12, 0.01, 3, 0.005, 'meters'),
      stemRadius: num(0.02, 0.003, 0.5, 0.001, 'meters'),
      tilt: num(12, 0, 45, 1, 'degrees of lean'),
      capTexture: tex('mushroom_cap_yellow'),
      stemTexture: tex('mushroom_stem'),
      capTile: num(2, 1, 8, 1, 'cap texture repeats around'),
    },
  },
  roots: {
    version: 2, // 2: sides / path points from the detail rule
    about: 'Roots hanging from a cave ceiling: a bundle of wobbling strands from the origin down, some forking. Origin = the point on the ceiling.',
    build: buildRoots,
    params: {
      seed,
      detail: DETAIL_PARAM,
      count: num(10, 1, 40, 1, 'strands'),
      length: num(2.2, 0.3, 8, 0.1, 'meters: longest strand'),
      spread: num(0.6, 0.05, 3, 0.05, 'meters: radius of the bundle at the ceiling'),
      thickness: num(0.05, 0.01, 0.3, 0.005, 'meters: strand radius at the top'),
      wobble: num(0.25, 0, 1, 0.01, 'how much the strands wander'),
      forks: num(0.4, 0, 1, 0.01, 'share of strands with a side strand'),
      barkTexture: tex('bark_root'),
      barkTile: num(0.8, 0.1, 5, 0.1, 'meters per texture repeat'),
    },
  },
};

/**
 * Triangles a model of this type and size should stay under (its full-detail mesh). The model lab shows the count
 * in red above it. Rough phone numbers: a forest view has a few hundred trees as meshes.
 * @param {{ generator: string, params: any }} entry
 */
export function triangleBudget(entry) {
  const p = resolveModelParams(entry.generator, entry.params);
  switch (entry.generator) {
    case 'tree':
      return Math.min(2500, Math.round(150 * p.height)); // 150 per meter of height, at most 2500
    case 'rock':
      return p.size < 1 ? 100 : p.size < 5 ? 350 : 1300;
    case 'wood':
      return 250;
    case 'plant':
      return 150;
    case 'mushroom':
      return 100 * Math.round(p.count);
    case 'roots':
      return 30 * Math.round(p.count);
    case 'building':
      return 3000;
    case 'furniture':
    case 'prop':
      return 400;
    case 'fence':
      return 300;
    default:
      return 1000;
  }
}

// farm models (no `detail`: boxes have no curves to refine)
MODEL_SCHEMAS.building = {
  version: 3, // 3: lower floor (12 cm) + entrance steps; 2: no rail across the doorway
  about: 'Walk-in farm buildings: house (plaster + timber frame, windows), barn (planks, wide doorway), windmill (tall, sails turning in the game). Doorway in the front (+z). Furnished in the world by its interior rules.',
  build: buildBuilding,
  params: {
    seed,
    kind: choice('house', ['house', 'barn', 'mill']),
    width: num(7, 3, 20, 0.1, 'meters along x (the ridge)'),
    depth: num(5, 3, 14, 0.1, 'meters along z (door side to back)'),
    wallHeight: num(2.8, 2.2, 10, 0.1, 'meters'),
    roofHeight: num(2.6, 0.5, 8, 0.1, 'ridge above the wall tops, meters'),
    overhang: num(0.6, 0, 2, 0.05, 'roof past the walls, meters'),
    doorWidth: num(1.2, 0.8, 5, 0.05, 'meters'),
    doorHeight: num(2.1, 1.8, 4.5, 0.05, 'meters'),
    windows: num(2, 0, 6, 1, 'house: windows per long side'),
    sailLength: num(5.5, 2, 9, 0.1, 'mill: meters from the hub to a sail tip'),
    wallTexture: tex('plaster_wall'),
    beamTexture: tex('wood_beam'),
    roofTexture: tex('thatch_roof'),
    floorTexture: tex('planks_floor'),
    foundationTexture: tex('stone_stove'),
    sailTexture: tex('cloth_linen'),
  },
};
MODEL_SCHEMAS.furniture = {
  version: 2, // 2: table stretchers leg to leg
  about: 'Furniture: bed, table, chair, bench, stove, chest, cabinet (both closed). Back side = -z (goes against a wall when a house is furnished).',
  build: buildFurniture,
  params: {
    seed,
    kind: choice('table', ['bed', 'table', 'chair', 'bench', 'stove', 'chest', 'cabinet']),
    metalTexture: tex('wood_beam', 'chest: bands and lock, cabinet: handles (dark)'),
    woodTexture: tex('planks_floor'),
    clothTexture: tex('cloth_linen', 'bed: mattress cover, pillow'),
    blanketTexture: tex('cloth_sack', 'bed: blanket'),
    strawTexture: tex('straw_bale', 'bed: straw mattress'),
    stoneTexture: tex('stone_stove', 'stove'),
    chimneyHeight: num(2.3, 0, 4, 0.05, 'stove: chimney top, meters (0 = none)'),
  },
};
MODEL_SCHEMAS.prop = {
  version: 1,
  about: 'Farm props: straw bale, grain sack, scarecrow.',
  build: buildProp,
  params: {
    seed,
    kind: choice('bale', ['bale', 'sack', 'scarecrow']),
    strawTexture: tex('straw_bale'),
    clothTexture: tex('cloth_sack'),
    woodTexture: tex('wood_beam', 'scarecrow pole'),
    headTexture: tex('cloth_sack', 'scarecrow head'),
  },
};
MODEL_SCHEMAS.fence = {
  version: 2, // 2: rails centered on the posts
  about: 'One fence section along +x (a post at each end, split-log rails). Build Geometry chains sections around fenced areas.',
  build: buildFence,
  params: {
    seed,
    length: num(2.5, 1, 5, 0.05, 'meters between the posts'),
    height: num(1.1, 0.5, 2, 0.05, 'meters'),
    rails: num(2, 1, 4, 1),
    postRadius: num(0.07, 0.03, 0.2, 0.005, 'meters'),
    woodTexture: tex('wood_beam'),
  },
};

/** "tree@1": stored in the manifest so a generator change marks its models stale. */
export function modelGeneratorTag(name) {
  return `model-${name}@${MODEL_SCHEMAS[name].version}`;
}

/** Parameters with defaults filled in. */
export function resolveModelParams(generator, params) {
  const schema = MODEL_SCHEMAS[generator];
  if (!schema) throw new Error(`unknown model generator "${generator}"`);
  const out = {};
  for (const [key, def] of Object.entries(schema.params)) out[key] = params?.[key] ?? def.default;
  return out;
}

/** Texture ids a model uses (bark, cards, rock, cut wood). */
export function modelTextures(entry) {
  const schema = MODEL_SCHEMAS[entry.generator];
  if (!schema) return [];
  const p = resolveModelParams(entry.generator, entry.params);
  return Object.entries(schema.params).filter(([, d]) => d.type === 'texture').map(([k]) => p[k]).filter(Boolean);
}

/** @returns {{ errors: string[], warnings: string[] }} */
export function checkModelParams(generator, params, at, textureIds) {
  const errors = [];
  const warnings = [];
  const schema = MODEL_SCHEMAS[generator];
  if (!schema) return { errors: [`${at}: unknown generator "${generator}"`], warnings };
  for (const [key, value] of Object.entries(params ?? {})) {
    const def = schema.params[key];
    if (!def) {
      warnings.push(`${at}: parameter "${key}" is not used by generator "${generator}"`);
      continue;
    }
    if (def.type === 'seed' && !(Number.isInteger(value) && value >= 0)) errors.push(`${at}: ${key} must be an integer >= 0`);
    if (def.type === 'choice' && !def.options.includes(value)) errors.push(`${at}: ${key} must be one of ${def.options.join(', ')}`);
    if (def.type === 'number' && !(typeof value === 'number' && value >= def.min && value <= def.max)) errors.push(`${at}: ${key} must be a number in ${def.min}..${def.max}`);
    if (def.type === 'texture' && value && textureIds && !textureIds.has(value)) errors.push(`${at}: ${key}: unknown texture "${value}"`);
  }
  return { errors, warnings };
}

/** The recipe's `collider` override (gen/models/collider.js). */
export function checkCollider(c, at) {
  const errors = [];
  if (c === undefined) return errors;
  if (!COLLIDER_TYPES.includes(c?.type)) errors.push(`${at}: collider.type must be one of ${COLLIDER_TYPES.join(', ')}`);
  for (const k of ['radius', 'height', 'fit']) {
    if (c?.[k] !== undefined && !(typeof c[k] === 'number' && c[k] > 0 && c[k] < 100)) errors.push(`${at}: collider.${k} must be a positive number (meters; fit: a factor)`);
  }
  return errors;
}

/**
 * Build the mesh of one model (one full-detail mesh; far away the game shows its baked impostor). Its triangle count
 * follows the shared detail rule (gen/models/detail.js) and the model's `detail` parameter.
 * @param {{ id: string, generator: string, params: object }} entry  models.json entry (one variant)
 * @param {(id: string) => number} layerOf  texture id -> layer in models/textures.json
 * @returns {import('../../engine/io/mesh.js').MeshData}
 */
export function buildModelMesh(entry, layerOf) {
  return buildModel(entry, layerOf).mesh;
}

/** The mesh + its collider (gen/models/collider.js). */
export function buildModel(entry, layerOf) {
  const schema = MODEL_SCHEMAS[entry.generator];
  if (!schema) throw new Error(`model "${entry.id}": unknown generator "${entry.generator}"`);
  const p = resolveModelParams(entry.generator, entry.params);
  const builder = schema.build(p, layerOf);
  const mesh = clusterOrder(builder.build()); // triangles sorted into compact clusters of 64 (gen/models/clusters.js)
  if (builder.spin) {
    // turning sails: the box (culling, BVH) must hold the whole circle they sweep, not just their pose at rest
    let r = 0;
    for (let v = 0; v < builder.vertexCount; v++) {
      if (!(builder.extras[v * 4 + 3] & FLAG_SPIN)) continue;
      r = Math.max(r, Math.hypot(builder.positions[v * 3 + 1] - builder.spin.y, builder.positions[v * 3 + 2] - builder.spin.z));
    }
    const bb = mesh.bounds;
    bb[1] = Math.min(bb[1], builder.spin.y - r);
    bb[4] = Math.max(bb[4], builder.spin.y + r);
    bb[2] = Math.min(bb[2], builder.spin.z - r);
    bb[5] = Math.max(bb[5], builder.spin.z + r);
  }
  // buildings: their free floor + doorway (furnishing) and the windmill's spin axis (exported with the model)
  return { mesh, collider: buildCollider(entry, builder, mesh), interior: builder.interior ?? null, spin: builder.spin ?? null };
}
