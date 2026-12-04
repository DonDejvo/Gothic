# Content formats

Everything the engine's tools read and write. The data lives in a **project**, not in the engine repository.

## 0. Project folder

A project is a folder anywhere on disk (local ones are kept in the engine's git-ignored `projects/`):

```
my-world/
  project.json        { "format": "gothic-project", "version": 1, "name": "My World" }
  recipes/            what you edit (sections 1-3): textures.json, terrain-types.json, models.json, world.json
  assets/             what the tools generate and the game loads (sections 4-6), + manifest.json
```

- **Recipes** (`recipes/*.json`): parameters, polygons, height points, cave graphs. The source of truth.
  Small, human-readable.
- **Assets** (`assets/...`): what the generators produce from recipes. Binary data, images, meshes.

File > New Project copies the engine's `templates/default/` (starter texture, terrain-type and model
libraries + a one-area world) and writes `project.json`. The engine backend (`server/api.js`) has one project
open at a time and serves it at the site root: `assets/world/heightmap.json` is fetched as
`/assets/world/heightmap.json`, a recipe as `/recipes/world.json`; tools write with `POST /api/save?path=...`.

### Engine state (not part of any project)

`.engine/state.json` in the engine folder (git-ignored, per computer): the open project, recent projects, the
last tool, the graphics settings (`engine/game/settings.js` GRAPHICS_FIELDS) and each tool's small view state
(`tools.<tool>`, e.g. the world editor's map position). Game settings (time of day, walk / fly) are not stored.

## Common rules

- Units: meters. World coordinates: `x` grows east, `z` grows south, `y` is up.
  On a top-down map, `x` is the column and `z` is the row (like image pixels, north at the top).
- World size: 2048 x 2048 m, `x` and `z` in `[0, 2048]`.
- All binary data is **little-endian**.
- Every recipe has `"format"` (which kind of file) and `"version"` (integer, bumped on breaking changes).
- Ids: lowercase letters, digits and `_`, unique within their file (`grass_meadow`, `cave_hill`).
- **No hidden randomness.** Every generator takes an explicit `seed` from the recipe. Same recipe = same output, always.
- Colors: `"#rrggbb"` strings, sRGB.

---

## 1. Texture library: `recipes/textures.json`

The fixed list of every texture the game needs. The texture lab shows this list; you can regenerate
one texture, a selection, or only the stale ones (see Manifest).

```json
{
  "format": "gothic-textures",
  "version": 1,
  "size": 512,
  "textures": [
    {
      "id": "grass_meadow",
      "group": "grass",
      "generator": "grass",
      "params": { "seed": 101, "baseColor": "#5b7a34", "colorVariation": 0.15, "density": 0.8, "dryness": 0.15 }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `size` | Texture width = height in pixels (power of two). |
| `group` | Category, used by the UI (`grass`, `forest`, `dirt`, `path`, `mud`, `sand`, `gravel`, `rock`, `bark`, `cards`). |
| `use` | Optional. `"terrain"` (default): terrain and cave textures; the splat map's texture indices count only these, in file order (max 32). `"object"`: only models use it (bark, cards, cut wood). `"water"`: the lake/river surface detail (generator `water`). Object and water textures are not loaded into the terrain arrays and don't count toward the 32. |
| `generator` | `grass`, `soil`, `stones`, `rock` (tiling ground/rock), `bark` (tiling, u = around the trunk, v = along it), `rings` (cut wood end, a disc), `card` (alpha cut-out: needle tufts, leaf clusters, fern, reeds, grass, flowers; attach point = bottom middle, does not tile), `water` (tiling: ripple heights -> normal map; B of the normal image = FOAM PATTERN 0..1 instead of roughness; RGB of the albedo = foam color). Each defines its own `params`. |
| `foliage` | Optional, terrain textures only: ground foliage grown where this texture is, up to 4 rules `[{ "card": "card_grass_meadow", "density": 3, "height": [0.35, 0.7] }]`. `card` = a card texture, `density` = tufts per square meter (all rules of a texture together at most 8), `height` = random range in meters, optional `shape`: `"tuft"` (default, 3 upright crossed cards: grass, reeds) or `"rosette"` (5 fronds leaning out: ferns), optional `shore: true` = grows only near water (density × the shore map: reeds, cattails). Placed every frame by the game in view of the camera (150 m radius, measured in 3D, full density up to 15 m, thinner beyond), see `engine/render/foliagePass.js`; Build Geometry copies the rules into `world/layers.json`. |
| `params.seed` | Required for every generator. |
| `params.*` | Defined (name, range, default) in `gen/materials/schemas.js`. Missing params use the default; the texture lab shows them all. |

Exported per texture (in `assets/textures/`), both 8-bit RGBA PNG, `size` x `size`:
- `<id>.albedo.png`: RGB = base color, **sRGB-encoded** (use an `-srgb` texture format or convert);
  A = height 0..1 (for height-based blending between textures).
- `<id>.normal.png`: R = normal along +u, G = normal along +v (both stored as `n * 0.5 + 0.5`;
  the up component is `sqrt(1 - R² - G²)`), B = roughness, A = ambient occlusion.
  Laid on the terrain, +u = +x (east) and +v = +z (south).

Compressed twins (what the game loads): `<id>.albedo.ktx2` + `<id>.normal.ktx2`, KTX2 files with Basis Universal
UASTC data (zstd-packed, all mipmaps, pixels taken as plain numbers: no sRGB flag), written next to the PNGs by the same
export (`gen/ktx2.js`). The game transcodes them at load to the compressed GPU format the device reads (ASTC 4x4,
BC7 or ETC2 RGBA, 1 byte per texel; `engine/gpu/ktx2.js`); a texture array uses them only if every layer has both
`.ktx2` files of the right size, else the PNGs (uncompressed). The same holds for impostor atlases
(`<variant>.impostor.color.ktx2` / `.normal.ktx2`). The PNGs stay for the tools and as the fallback.

Cards (`card` generator): A of the albedo = coverage (0 = transparent, cut out with an alpha test) instead of height.

Apart from cards, the alpha channels hold data, not transparency. PNGs are written with exact bytes (not through a
canvas, which would multiply color by alpha). Load them with
`createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })`.

All textures except `card` and `rings` tile seamlessly (every noise wraps around the texture edge).

Recipe input hashed for the manifest: `{ size, generator, params with defaults filled in }`.
Changing `size`, any param, or a generator's version marks the texture stale.

## 2. Terrain types: `recipes/terrain-types.json`

Terrain types are what the world map uses (an area is "grass" or "rock"). Each type maps to one or
more textures from the library and adds its own small-scale height detail.

```json
{
  "format": "gothic-terrain-types",
  "version": 1,
  "types": [
    {
      "id": "grass",
      "color": "#6a9a3a",
      "textures": [["grass_meadow", 0.6], ["grass_lush", 0.4]],
      "variationScale": 30,
      "detail": { "amplitude": 0.8, "scale": 35 }
    }
  ],
  "slope": { "texture": "rock_cliff", "fromDeg": 38, "toDeg": 50 }
}
```

| Field | Meaning |
|---|---|
| `color` | Color of this type in the editor's map view. |
| `textures` | `[textureId, weight]` pairs. Inside an area of this type, the textures are mixed by a noise pattern; weights say how much of each. |
| `underground` | Optional. Id of the terrain type whose textures caves use below this type (e.g. grass -> `dirt`: nothing grassy underground). Default: the type itself. |
| `variationScale` | Size in meters of the patches of that noise pattern (30 = patches roughly 30 m across). |
| `detail.amplitude` | Height of the small bumps added on top of the interpolated height, in meters. Rock: large; path: ~0. |
| `detail.scale` | Size of those bumps in meters. |
| `caveScatter` | (Top level, next to `types`.) Objects on the cave meshes: `[{ "model": "mushroom_cave", "density": 40, "scale": [0.7, 1.5], "surface": "floor" }]`. `surface` = `floor` (triangles facing up) or `ceiling` (facing down; models hang from their origin, e.g. `roots`), density per 1000 m² of that surface. Placed on the cave mesh by Build Geometry (`gen/scatter/caveScatter.js`), never on the strip at an opening (the terrain's own rules cover that ground). |
| `scatter` | Optional. Objects placed on this type by "Build Geometry": `[{ "model": "pine", "density": 8, "scale": [0.7, 1.3], "maxSlope": 35 }]`. `model` = a model group (entry id in `recipes/models.json`, e.g. `pine` = all its variants; each placed object gets one variant, picked by hash) or a single variant id, `density` = objects per 1000 m², `scale` = random range, `maxSlope` = degrees. Jittered grid (one candidate per cell), skipped on paths/rivers and outside areas of this type; see `gen/scatter/scatter.js`. |
| `fence` | Optional. `{ "model": "fence" }`: Build Geometry puts sections of this model (one section = the model along its +x, post to post) along the curved outline of every area of this type, evenly spaced (each scaled a little to fit), with a gap where a path / river crosses the outline (`gen/scatter/placed.js` placeFences). Used by `pasture` (fenced meadow). |
| `single` | Optional. `[{ "model": "scarecrow" }]`: exactly ONE of each per area of this type (a field: one scarecrow), at a hashed spot inside the area, 5 m or more from its edge and off paths, turned randomly (`gen/scatter/placed.js` placeSingles). |
| `slope` | On every terrain type, slopes steeper than `fromDeg` fade into `texture`, fully at `toDeg`. Cliffs get rock automatically. |

## 3. World map: `recipes/world.json`

Describes the whole map (except cave interiors) with shapes, not pixels.

```json
{
  "format": "gothic-world",
  "version": 1,
  "size": 2048,
  "seed": 1,
  "areas": [ ... ],
  "lines": [ ... ],
  "caves": [ ... ],
  "lights": [ ... ],
  "players": [ ... ],
  "empties": [ ... ],
  "collections": [ ... ]
}
```

### 3.1 Areas

An area is a polygon with a terrain type and height points.

```json
{
  "id": "valley_floor",
  "type": "grass",
  "polygon": [[1744, 1024], [1533, 1533], [1024, 1744], [515, 1533]],
  "heights": [[1024, 1024, 40], [1500, 1024, 55]],
  "edge": 25,
  "detail": { "amplitude": 0.5, "scale": 40 }
}
```

| Field | Meaning |
|---|---|
| `polygon` | Control points `[x, z]`, at least 3, in order (either direction), edges must not cross. The outline is a smooth curve through them (centripetal Catmull-Rom, `engine/math/curve.js`); `[x, z, 1]` marks a SHARP corner (the outline arrives and leaves in straight lines). Generators use the curve as a polyline (within 0.5 m of the true curve), see `gen/recipes/curved.js`. |
| `heights` | Height points `[x, z, height]`, at least 1. Should lie inside the polygon. |
| `edge` | Width in meters of the blend zone at the border with neighboring areas. Small = sharp step (a cliff), large = gentle slope. |
| `detail` | Optional. Overrides the terrain type's `detail` for this area. |
| `water` | Optional. A lake: `{ "height": 11, "waves": 0.35 }`. `height` = absolute height of the flat surface (the ground under it should be lower: put the area's height points below it). `waves` 0..1 = how rough the surface looks (lighting only, the surface stays flat). See `world/water`. |

**Draw order:** areas later in the list are on top. A typical map starts with one big area covering
the whole world (e.g. the mountains around a valley), then puts the valley and smaller areas over it.

**How the terrain is computed** (implemented in `gen/terrain/`; GPU passes in `shaders/terrain.wgsl`):

1. **Height inside one area** (`heightModel.js`): a smooth surface passing exactly through all of
   that area's height points, **clamped to the range of its points** (never higher than the highest
   point, never lower than the lowest).
   - 1 point = flat area at that height.
   - 2 points (or several on one line) = a ramp along them, level across.
   - 3+ points = thin-plate spline: the shape a thin metal sheet takes when bent to touch every point.
   - Example: a meadow with points at 40 m in the middle and 55 m near the east edge
     rises gently toward the east.
   - Two height points closer than 0.5 m are an error.
2. **Gaps** (land covered by no area): every area contributes with weight `1 / (d² + 1)`, where
   `d` = distance to the area in meters. So areas don't have to touch.
3. **Areas on top, in list order**: inside an area (deeper than `edge/2` from its border) the area
   fully replaces whatever is below; across the border it blends over `edge` meters (half on each side).
   - Example: a valley at 40 m with `edge: 10` next to a mountain at 200 m gives a steep 160 m wall.
   - The same pair with `edge: 200` gives a long hillside.
4. **Terrain type** is blended with exactly the same weights. It decides the textures and the detail bumps.
5. **Lines** (in list order): `flatten` pulls the height toward the area height at the closest
   point of the centre line (so a road is level across but follows the land along its length),
   `carve` lowers it; the line's terrain type is painted with the same cover.
6. **Detail bumps**: `amplitude * noise(position / scale)`, settings blended like the type.
7. **Splat** (2 m grid): each terrain type picks among its textures with noise of size
   `variationScale` (shares = weights, soft transitions); slopes steeper than `slope.fromDeg`..`toDeg`
   fade to the slope texture; the two strongest textures are stored. Cave entrances set the hole byte.

Limits (shader arrays): 128 areas, 16 terrain types, 32 textures.

### 3.2 Lines

Paths, roads, river beds: polylines drawn over areas.

```json
{
  "id": "main_road",
  "type": "path",
  "points": [[1024, 1700], [1100, 1400], [1350, 1200]],
  "width": 4,
  "edge": 3,
  "flatten": 1.0,
  "carve": 0.3
}
```

| Field | Meaning |
|---|---|
| `type` | Terrain type painted along the line. |
| `points` | `[x, z]` points, at least 2, a smooth curve through them like area outlines (`[x, z, 1]` = sharp corner; the ends are always straight). The line follows the terrain height underneath. |
| `width` | Full width in meters. |
| `edge` | Blend width at each side, in meters. |
| `flatten` | 0..1. How much the terrain is leveled across the line (1 = flat cross-section, like a real road). |
| `carve` | Meters the line is lowered below the surrounding terrain (river beds, sunken paths). |
| `water` | Optional. A river: `{ "depth": 2, "speed": 1.8, "reverse": false }`. `depth` = surface height above the bed (keep it below `carve`), `speed` = m/s (faster = rougher), flow from the first point to the last (`reverse: true` = the other way). See `world/water`. |

Lines are applied after areas, in list order.

### 3.3 Caves

A cave is a graph: chambers connected by tunnels. Caves have no textures of their own: they look like the terrain above them (see `world/caves.json`).

```json
{
  "id": "cave_hill",
  "seed": 7,
  "nodes": [
    { "id": "hall", "p": [650, 60, 820], "r": 9 },
    { "id": "mouth", "p": [610, 84, 800], "r": 3 }
  ],
  "tunnels": [
    { "from": "hall", "to": "mouth", "via": [[625, 72, 805]] }
  ],
  "roughness": { "amplitude": 0.8, "scale": 3 }
}
```

| Field | Meaning |
|---|---|
| `nodes[].p` | Chamber center `[x, y, z]`, `y` = absolute height in meters. |
| `nodes[].r` | Chamber radius in meters. |
| `tunnels[]` | Connects two chambers. `via` = optional bend points `[x, y, z]`. The radius runs from the `from` chamber's radius to the `to` chamber's (by length). |
| `roughness` | Noise applied to the walls: `amplitude` in meters, `scale` = size of bumps in meters. |

Entrances are not listed: a tunnel whose center line crosses the ground IS an entrance. Chambers above the ground are
not built; they only lead a tunnel out of the ground.

How caves are built (`gen/caves/caveGenerator.js`, world editor: "Build Geometry"; all caves -> ONE mesh):
1. Shapes (`caveShapes`): a sphere per chamber, a tube per tunnel piece (between bend points), both cut flat 0.6 x
   radius below the center / axis (a floor to walk on). Joined with a smooth minimum (1.5 m), plus `roughness` noise
   = the cave distance (< 0 inside the cave). Walls and ceilings (not floors: found by comparing the distance 1.5 m
   lower; weight walls 0.7, ceilings 1): noise in three sizes, stretched vertically, all scaled by the local radius r:
   lumps (spacing 0.7 r, amplitude 0.3 r), rock ribs (0.25 r, 0.11 r), bumps (0.1 r, 0.035 r): natural caves.
   Walls go both ways (wider in places); ceilings only come down (never higher: no breaking up through the ground).
2. Rock field on a 2 m grid (GPU, `gen/caves/shaders/caveField.wgsl`): rock = below the ground AND outside the
   cave, the edge where they meet rounded over 2 m (`FILLET`): the ground bends smoothly into each opening. Nothing is
   built above the ground: a tunnel crossing the ground IS an entrance; chambers above the ground do nothing.
3. Surface nets (CPU, `gen/caves/surfaceNets.js`) -> triangles facing the air (decided per grid edge, each 4-point
   patch split along the diagonal that does not fold).
4. Cut: keep the cave walls, the fillet and a 60 cm strip (`BAND`, 2 cm under the terrain, + a 0.6 m skirt hanging down from its outer edge, both sides) of plain terrain around each opening; a vertex is
   kept if the cave distance at it OR the terrain's hole mask at its x, z says "opening", so the mesh is always there
   where the terrain drops pixels. The strip and the plain-terrain part are moved onto the full-detail terrain along
   their normals and get rim weight 1 (the game moves them onto the terrain as drawn at its current detail level).
5. Hole mask (GPU): the cave distance at the ground minus the fillet, 0.25 m apart, in 32 m tiles (see `world/caves.json`).
6. Triangles tagged with their part (nearest chamber / tunnel), grouped per part into 64-triangle clusters (the game
   culls each cluster; a part's last cluster is filled with empty triangles).
Scattered objects within 1 m of an opening and ground foliage inside one are left out.
The mesh depends on the terrain, so the terrain and all caves are always built together ("Build Geometry").
Older recipes with `entrances`, tunnel `r` or chamber `floor` are converted when the world editor loads them.

### 3.4 Lights (static, baked)

```json
{ "id": "light_1", "p": [650, 53, 820], "color": "#ffa860", "intensity": 2, "range": 12, "parent": "cave_hill" }
```

| Field | Meaning |
|---|---|
| `p` | Position `[x, y, z]`, `y` = absolute height in meters. |
| `color` | "#rrggbb" (sRGB, converted to linear for the lighting math). |
| `intensity` | Brightness multiplier. |
| `range` | No light beyond this distance (meters). |

Static lights are baked in the world editor with "Build Lighting" (no shadows yet): into the terrain light map
(`world/lights.json`) and into the baked-light bytes of every cave mesh (the geometry stays as built).
Falloff: `(1 - d²/range²)² / (1 + 0.02 d²)`, the same in `gen/lights/bake.js` and `common/lighting.wgsl`.

### 3.5 Parenting (any object)

Every object (area, line, cave, light, player, empty, collection) may have `"parent": "<id of another object>"`.
Positions are always stored in world coordinates; the world editor moves / rotates / scales all
descendants together with an object (object mode). No cycles; deleting an object un-parents its children.

**y follows parent** (objects with a height: lights, player, caves; areas and lines are flat 2D shapes):

| Field | Meaning |
|---|---|
| `yFromParent` | Optional, default `true` when the object has a parent. `false` = y set by hand. Without a parent y is always set by hand. |
| `yOffset` | Optional, meters above the parent. Missing = 1.75 for a light (0 when its parent is a cave: on the cave's center line), else 0. |

The world editor sets y after every finished edit (not during a drag) and after Build Geometry, parents before children:
`y = parent height at the object's x, z + yOffset`, where the parent height is
- cave: the closest point of the cave graph (chamber centers, tunnels through their bend points, entrance tubes), measured top-down;
- light / player: the parent's y;
- area / line: the terrain height.

For a cave, y means its first chamber's y; all chambers and bend points move together.
y is stored in the file as usual (the game never computes it).

### 3.6 Player start

```json
"players": [ { "id": "player_1", "p": [1024, 42, 1100], "yaw": 90 } ]
```

At most one. `p` = the feet (the camera's eyes are 1.7 m higher), `yaw` = facing direction in degrees,
0 = north (-z, up on the map), 90 = east (+x). Exported as `assets/world/player.json` on every recipe save.

### 3.7 Placed models (houses, barns, mills, props)

```json
"models": [ { "id": "model_1", "model": "house", "p": [1012, 54.2, 980], "yaw": 180, "scale": 1, "parent": "farm" } ]
```
| Field | Meaning |
|---|---|
| `model` | A model group of `recipes/models.json` (each placed object gets one of its variants, by a hash of its id) or one variant id. |
| `p` | Position. Build Geometry sets the height itself: the ground there; a building (a model with `interior`) stands on the HIGHEST ground under its footprint (its stone foundation reaches 1 m down). |
| `yaw` | Degrees: where the model's front (+z, a building's doorway) faces. 0 = north (-z), 90 = east. The game turns the model by yaw + 180°. |
| `scale` | Optional, default 1. |

Build Geometry (`gen/scatter/placed.js`): the model + for buildings the furniture of their group's `furnish` rules
(`recipes/models.json`), trees / rocks of the scatter rules kept 1.5 m out of building footprints, and the splat map
under them (+ 0.8 m) set to `path_dirt` (no grass grows through the floors).

### 3.8 Empties and collections (grouping, editor only)

```json
"empties":     [ { "id": "camp_center", "p": [1600, 48, 1070] } ],
"collections": [ { "id": "camp_lights" } ]
```

Both exist only to group other objects through `parent`; the game ignores them.
- **Empty**: just a position `p`. Children move / rotate / scale with it; children can take their y from it.
- **Collection**: a folder with no shape or position. Selecting it in the editor transforms all its members.
  On the map its members count as top-level objects. For "y follows parent" a collection is skipped:
  its members follow the collection's own parent (if any).

---

## 4. Binary grids: `.json` + `.bin`

Heightmap, splat map, normal map, horizon map: all use one format, a JSON header plus a raw binary file
with the same name.

`assets/world/heightmap.json`:
```json
{
  "format": "gothic-grid",
  "version": 1,
  "width": 2049,
  "height": 2049,
  "channels": 1,
  "type": "u16",
  "spacing": 1,
  "origin": [0, 0],
  "range": [0, 300]
}
```

| Field | Meaning |
|---|---|
| `width`, `height` | Samples per row, number of rows. |
| `channels` | Values per sample, stored interleaved (RGBA-style). |
| `type` | `u8`, `u16`, `i8`, `f32`. |
| `spacing` | Meters between samples. Sample `(i, j)` is at world `x = origin[0] + i * spacing`, `z = origin[1] + j * spacing`. |
| `range` | Optional, integer types only: raw value 0 maps to `range[0]`, the type's max value maps to `range[1]`, linearly. Without `range`, raw integers are used as-is. |

`.bin`: `width * height * channels` values, rows in order of growing `z`, `x` fastest inside a row.

Example: height at world `(10, 3)` = sample `i = 10, j = 3` = value index `3 * 2049 + 10`.
With `u16` and `range [0, 300]`, raw `32768` = `32768 / 65535 * 300` = 150.0 m. (Precision: 300 m / 65535 ≈ 4.6 mm.)

World grids:

| File | Size | Type | Content |
|---|---|---|---|
| `world/heightmap` | 2049² @ 1 m | `u16`, 1 channel, range | Terrain height. |
| `world/splat` | 1025² @ 2 m | `u8`, 4 channels | R = texture layer A, G = texture layer B, B = blend weight of B (0..255), A = unused (0; cave openings are in `world/caves.json`). |
| `world/normals` | 2049² @ 1 m | `i8`, 2 channels | Normal x, z (y reconstructed). |
| `world/horizon` | 1025² @ 2 m | `u8`, 8 or 16 channels | Horizon angle per direction (later, lighting). |

Texture layer indices in the splat map = position of the texture in `textures.json`.

### `world/layers.json`

Written by the world editor's Build Geometry, so the game knows what each splat layer index means
without reading recipes:

```json
{
  "format": "gothic-terrain-layers",
  "version": 1,
  "size": 512,
  "tileMeters": 4,
  "layers": [
    { "id": "grass_meadow", "color": "#6a9a3a", "albedo": "textures/grass_meadow.albedo.png", "normal": "textures/grass_meadow.normal.png" }
  ]
}
```

| Field | Meaning |
|---|---|
| `size` | Texture size the game loads them at (images of another size are rescaled). |
| `tileMeters` | One texture repeat covers this many meters of terrain. |
| `layers[i]` | Splat layer `i`. `color` = fallback: color of the first terrain type using this texture (else its base color). The game shows it when an image is missing, so a region never disappears. |

## 5. Meshes: `.mesh`

Used for caves, trees, rocks, huts. Laid out like the GPU buffers, so loading = fetch + upload.

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `GMSH` (bytes `47 4D 53 48`) |
| 4 | 4 | version (u32) = 1 |
| 8 | 4 | vertexCount (u32) |
| 12 | 4 | indexCount (u32) |
| 16 | 4 | vertexStride: bytes per vertex (u32) |
| 20 | 4 | indexFormat: 16 or 32 (u32) |
| 24 | 4 | attributeCount (u32) |
| 28 | 4 | vertexDataOffset in bytes (u32, multiple of 16) |
| 32 | 4 | indexDataOffset in bytes (u32, multiple of 4) |
| 36 | 4 | flags (u32, reserved, 0) |
| 40 | 24 | bounds: min x, y, z, max x, y, z (f32) |
| 64 | 8 per attribute | semantic (u8), format (u8), offset in vertex (u16), reserved (u32) |

Then vertex data (interleaved, `vertexCount * vertexStride` bytes) and index data.

Semantics: `0` position, `1` normal, `2` uv, `3` color, `4` sky visibility, `5` local light, `6` tangent, `7` texture layers (A, B, weight of B, 0).
Formats: `0` float32x3, `1` float32x2, `2` float32, `3` unorm8x4, `4` snorm8x4, `5` float32x4, `6` float16x2, `7` float16x4
(names match WebGPU vertex formats).

Semantic `8` = object extra (see below), `9` = water flow speed (float32), `10` = water params (unorm8x4). Format `8` = uint8x4.

Models have ONE mesh (`models/<id>.mesh`, full detail) + an impostor for far away (no low-poly levels; user decision).
Collider (`models/models.json` entry `collider`, model space at scale 1, `gen/models/collider.js`):
`{ "shapes": [{ "type": "capsule", "a": [x,y,z], "b": [x,y,z], "r": 0.3 }, { "type": "hull", "vertices": [[x,y,z]...],
"triangles": [[i,j,k]...] }, { "type": "mesh" }] }` (hull triangles counter-clockwise from outside; mesh = the
model's own triangles); empty = walk through. Recipe override: `"collider": { "type": "auto" | "none" | "capsule" |
"box" | "hull" | "mesh", "radius", "height", "fit" }`.
Their triangles are ordered so that every run of 64 (a "cluster", the unit the game draws) is a compact patch of
the model (`gen/models/clusters.js`); the game puts all model meshes into one shared vertex + index buffer.

Object meshes (models, `gen/models/meshBuilder.js`): model space, origin at the bottom center, y up; triangles
counter-clockwise seen from outside (cards: two copies, one per side). Vertex = 28 bytes:
position float32x3 + normal snorm8x4 + uv float32x2 + extra uint8x4 = (texture layer in `models/textures.json`,
wind weight 0..255, ambient occlusion 0..255, flags: 1 = alpha-tested card, 2 = triplanar). Triplanar vertices
(rocks) don't need uvs: uv.x = texture repeats per meter.

Cave mesh (`world/caves.mesh`, all caves): vertex = position float32x3 (world space) + normal snorm8x4 +
layers uint8x4 (texture A, texture B, weight of B, rim weight 0..255) + baked light unorm8x4 (sqrt-encoded rgb, Build
Lighting) = 24 bytes; 32-bit indices, 64 triangles (192 indices) per cluster. Triangles face the air (seen from inside
the cave, and from outside through an opening). The textures are the terrain textures of the AREA above each vertex
(paths and rivers are surface-only), using each type's `underground` textures. Rim weight: how much the vertex follows
the terrain as drawn (1 = the strip of terrain kept around an opening; fading to 0 within 1.5 m into the opening);
there the cave shader also uses the terrain's own look.


Ground foliage (since Build Geometry with `terrain@6` + foliage rules): every layer has `"foliage": [{ "card": 0, "density": 3, "height": [0.35, 0.7] }]`
(card = index into `foliageCards`; plus `shape` / `shore` when set), and the file has `"foliageCards": [{ "id", "color", "albedo", "normal" }]`: the card
textures the rules use, loaded by the game as one texture array.
### `recipes/models.json` and `models/models.json`

Recipe, edited in the model lab (one model per line):
```json
{ "format": "gothic-models", "version": 2, "models": [
  { "id": "pine", "variants": 4, "generator": "tree", "impostorFrom": 120, "params": { "seed": 11, "height": 18, ... } } ] }
```
| Field | Meaning |
|---|---|
| `id` | Group name (what scatter rules use). Variants are exported as `<id>_1` .. `<id>_N`. |
| `variants` | Number of variants; variant k uses `seed + k - 1`, all other params shared. |
| `generator` | `tree` (trunk, branches, twigs, foliage cards), `rock` (triplanar), `wood` (stump / log), `plant` (cards only: bush, fern, clump), `mushroom`, `roots`, `building` (house / barn / mill: walk-in, doorway at +z), `furniture` (bed, table, chair, bench, stove, chest, cabinet: back = -z), `prop` (straw bale, sack, scarecrow), `fence` (one section along +x). Params, ranges, defaults: `gen/models/schemas.js`. |
| `impostorFrom` | Meters (distance to the bounding sphere center): closer = the full mesh, farther = the impostor. |
| `furnish` | Buildings only (world editor Build Geometry, not the model): `[{ "model": "bed", "place": "corner", "count": [1, 2] }, { "model": "table", "place": "center", "count": 1, "chairs": { "model": "chair", "count": [2, 4] } }, ...]`. `place`: `corner` (back against one wall, a side against the other), `wall` (back against a wall), `center` (the room's middle, turned along x or z; `chairs` around it, facing it). Filled in order on the building's free floor, never in the doorway, never overlapping. `count`: a number or [min, max]. |

Exports (model lab "Export selected"):
- `assets/models/<variant>.mesh`
- `assets/models/<variant>.impostor.color.png` + `.impostor.normal.png` (one per model VARIANT): 576 x 64
  atlases of 9 pictures in one row, 64 px each: pictures 0..7 from the side at eye height, picture v from the
  direction (cos(v·45°), 0, sin(v·45°)) in model space; picture 8 from straight above
  (`engine/shaders/common/impostorViews.wgsl`); orthographic, fitting the bounding sphere; picture right/up = `viewBasis`.
  Color: albedo (sRGB) with AO multiplied in, alpha = coverage; transparent pixels are 0 (premultiplied).
  Normal: normal relative to the picture (x = right, y = up, z = toward the camera) * 0.5 + 0.5, alpha = depth
  (0 = back of the sphere, 1 = front). The game shows the 2 nearest side pictures (cross-faded) on an upright quad
  that turns around the vertical axis to face the camera, and the top picture on a flat quad; by camera
  elevation: only ONE is drawn, the side quad below 52.5°, the top quad from 52.5° on (no fade). Normals are turned back with each picture's own frame.
- `assets/models/textures.json`: the object textures in layer order (every texture any model uses, in order of
  first use in the recipe), same shape as `world/layers.json`. The game loads them into two texture arrays.
- `assets/models/models.json` (what the game and the scatter read):
```json
{ "format": "gothic-model-index", "version": 2, "models": [
  { "id": "pine_1", "group": "pine", "mesh": "models/pine_1.mesh", "impostorFrom": 120,
    "sphere": [-0.28, 9.92, 0.17, 12.23], "bounds": [-5.04, -0.4, -4.37, 4.47, 20.23, 4.71], "shading": "cutout", "triangles": 4612,
    "impostor": { "color": "models/pine_1.impostor.color.png", "normal": "models/pine_1.impostor.normal.png", "views": 9, "width": 576, "height": 64,
                  "sphere": [-0.28, 9.92, 0.17, 12.23] } } ] }
```
Buildings also have `"interior": { "floor": [x0, z0, x1, z1], "y": 0.2, "height": 2.6, "door": { "z": 2.5, "from": -0.6, "to": 0.6 } }`
(model space: the free floor inside the walls, the floor height, the doorway in the front wall) for furnishing, and the
windmill `"spin": { "y": 8.1, "z": 0 }`: vertices flagged 4 (`FLAG_SPIN`, the sails) turn in the game around the axis
along model x through (y, z) (object.wgsl; the model's GPU record holds y, z). Its `bounds` cover the sails' whole sweep.

`sphere` = bounding sphere at scale 1 (center xyz, radius): its center is where the impostor distance is measured from
(the occlusion test uses the tighter box from `bounds`). `impostor.sphere` = the sphere the
group's pictures were taken of (the impostor quad's center and size). `bounds` = mesh box.
`shading`: `opaque` (uv-mapped), `cutout` (has alpha-tested cards; drawn after the opaque ones), `triplanar` (rocks).
Recipe input hashed per variant: generator, params (with its seed), impostorFrom, the impostor bake version and the object texture layer list
(a model changes when the layer numbers change).

### `world/objects.json` + `world/objects.bin`

8 floats per object: x, y, z, yaw (radians), scale, model index, darkness (0 = daylight, toward 1 = deep in a
cave: no sun / sky light = 1 - exp(-depth below the terrain / 3 m)), 0. Objects on the surface come from the terrain
types' `scatter` rules (not within 1 m of a cave opening), objects in caves from terrain-types.json `caveScatter`
(floor: mushrooms, stones; ceiling: roots; not under less than 1.5 m of rock), then the hand-placed models (world.json
`models`) with their buildings' furniture, then fence sections (terrain types with `fence`).

Placed objects, written by "Build Geometry" (scatter rules; hand-placed objects later).
```json
{ "format": "gothic-objects", "version": 1, "count": 11942, "floatsPerObject": 8, "models": ["pine_1", "pine_2", "..."] }
```
`objects.bin` = `count` x 8 float32: x, y, z (model origin in the world), yaw (radians, 0 = facing north),
scale, model index (into `models`), 0, 0. The game builds the BVH from these at load.

### `world/caves.json`

Written by the world editor (Build Geometry; Build Lighting rewrites the mesh's baked light); the game reads this file,
the mesh and the hole mask.

```json
{
  "format": "gothic-caves",
  "version": 2,
  "mesh": "world/caves.mesh",
  "layers": { "slope": 12, "slopeFrom": 38, "slopeTo": 50 },
  "clusterTriangles": 64,
  "caves": [{ "id": "cave_hill", "firstCluster": 0, "clusterCount": 1754, "bounds": [889.1, 50.0, 867.6, 1075.1, 94.2, 956.1] }],
  "holes": { "file": "world/caveHoles.bin", "tileSize": 32, "samples": 129, "tiles": [[33, 16], [33, 17]] }
}
```

| Field | Meaning |
|---|---|
| `mesh` | All caves in one mesh (see the cave mesh vertex above). `null` when there are no caves. |
| `layers` | The terrain's slope rule for cave walls: `slope` = texture layer of `terrain-types.json → slope.texture`, plus its angles. Cave surfaces use the region textures stored in their vertices (floors); steeper surfaces (walls, ceilings) fade into the slope texture, like steep terrain. |
| `caves[]` | Per cave: its clusters (`firstCluster`, `clusterCount`) and its box (min x, y, z, max x, y, z). Inside a box (x/z) the fly camera may go below the ground. |
| `holes` | The openings in the terrain. `caveHoles.bin` = per tile in `tiles` ([i, j] = the 32 m tile at x = 32 i, z = 32 j) `samples` x `samples` bytes, rows along +z, 0.25 m apart (the border samples are the same in both neighbors); value = round(clamp(mask, -1, 1) x 127.5 + 127.5), mask = meters to the opening's edge (cave distance at the ground minus the fillet), < 0 = opening. The terrain shader drops its pixels where the bilinear mask < 0 (only squares over such a tile use the pipeline that can drop pixels); physics cuts the terrain triangles along it (64 m chunks with an opening become triangle meshes). |

The game: `engine/render/cavePass.js` + `cave.wgsl` (vertex pulling, clusters, the rim follows the drawn terrain) and
`caveCull.wgsl` (two-phase culling: last frame's visible clusters are drawn with the terrain, the Hi-Z pyramid is built,
then every cluster is tested; the newly visible ones are drawn right away).

### `world/player.json`

```json
{ "format": "gothic-player-start", "version": 1, "p": [1024, 42, 1100], "yaw": 90 }
```

Copy of the player start (see 3.6), written by the world editor when the recipe is saved. Without it the
game starts above the map center.

### `world/water.json` + `world/water.mesh`

All water of the world (lakes + rivers) in ONE mesh, drawn with one draw call (`engine/render/waterPass.js`,
`engine/shaders/water.wgsl`). Made by Build Geometry (`gen/water/water.js`), after the terrain.

```json
{ "format": "gothic-water", "version": 1, "mesh": "world/water.mesh", "texture": "water", "textureSize": 512, "lakes": 1, "rivers": 1, "triangles": 7498 }
```

`mesh` is null when the world has no water. `texture` = id of the texture lab texture (`use: "water"`) for the ripples and foam.

Vertex = 28 bytes, world space: position float32x3 + uv float32x2 (meters; lakes: world x, z; rivers: across,
along the flow in "texture meters": the 3D distance, but on a fall each meter counts 1/4, so the pattern is
stretched into streaks) + flow speed float32 (texture meters/s along +v; lakes 0) + params unorm8x4
(foam 0..1, waves 0..1, 255 = river / 0 = lake, fall 0..1 = falling sheet). Indices 16 or 32 bit, triangles
sorted by height, lowest first. The game blends water AND writes depth: the depth keeps a nearer water surface
in front of a farther one from every side (a river behind the top of its waterfall, seen from in front of the
fall); the sort makes higher water (a river seen from above) blend over the lower fall behind it.
Triangles are drawn from both sides.

How the surfaces are made:
- **Lake** (area with `water`): 4 m grid cells at `water.height`, kept up to `edge / 2 + 2` m outside the polygon
  (the area border is the middle of its blend zone, so the shore can lie outside it). A cell is dropped when the
  ground is above the water everywhere in it. The rest of the overlap is hidden under the ground (depth test):
  that is the shoreline.
- **River** (line with `water`): a ribbon every 2 m along the line, level across, half width =
  `width / 2 + edge + 0.5` m. Surface = bed height at the centre + `depth`, never above the lower bank top
  (ground at `width / 2 + edge` on each side) - 0.2 m, smoothed over ±6 m, never rising in the flow direction,
  and always at least min(0.5 m, depth / 2) above the bed (else the smoothing pulls it into the rock at a brink).
- **Waterfall**: where the river surface drops more steeply than ~15°..35° (e.g. crossing into a lower area),
  `fall` goes 0 -> 1 (opaque falling sheet, 3x faster). Foam = the fall, fading in over 8 m above the brink and out
  over 30 m below it (the churned pool), so calm water never jumps to full foam.
  On a fall the sheet is fitted to the gorge: each side ends where the rock rises above the water (the walls of
  the carved slot), and the sheet is pushed 1.5 m forward, off the rock face behind it.

Under water: the game looks up the surface above the camera on the CPU (`engine/world/waterSurface.js`, falls
excluded, not inside caves) and sets `frame.water`; the shared fog then becomes thick murky green
(`fog.wgsl` underwaterFog), the sky is water color, and the surface seen from below shows the sky only in a
window straight up (elsewhere it mirrors the water).

Shading (cheap, no extra render pass): drawn after everything opaque and the sky, blended (premultiplied alpha),
writes depth (nearer water hides farther water). How much of the ground shows through fades with the water crossed (depth from the heightmap
texture / view steepness); Fresnel (Schlick: 2% reflection looking straight down, 100% looking flat across) mixes
in the sky + sun glint; foam on waterfalls, fast water and shores.

### `world/horizon.json` + `world/horizon.bin`

Terrain shadows for every time of day (Build Lighting, `gen/bake/horizon.js`). `{ "width": 1025, "height": 1025,
"spacing": 2, "directions": 8 }`. `.bin` = plane A (RGBA = directions 0..3) then plane B (directions 4..7),
width x height x 4 bytes each, rows along +z. Direction k = k x 45° from +x toward +z. Byte = the highest terrain
angle seen that way from 0.5 m above the ground, 0..255 = 0..90°.

### `world/shore.json` + `world/shore.bin`

Where foliage rules with `shore: true` grow (Build Geometry, `gen/water/shore.js`): a u8 grid on the splat map's
grid (1025 x 1025, 2 m). 255 = under water: no foliage grows there at all (rivers, lakes; plants only along the
banks). On land 254 next to water, fading to 0 at 10 m away, only where the ground is at most 6 m above that
water's surface; 0 elsewhere. Header like the other grids.

### `world/lights.json`

Terrain light map of the static lights, as patches (like the cave holes):

```json
{ "format": "gothic-lights", "version": 1, "spacing": 2, "patches": [ { "x0": 310, "z0": 395, "w": 13, "h": 13, "data": "<base64>" } ] }
```

`x0`, `z0`, `w`, `h` are in light map texels (2 m apart, same grid as the splat map). `data` = RGBA bytes,
rgb = `sqrt(light / 4)` (more precision in the dark, values up to 4), a = 255. Outside the patches: no baked light.

## 6. Manifest: `assets/manifest.json`

Tracks what was generated from which recipe, so tools know what is stale.

```json
{
  "format": "gothic-manifest",
  "version": 1,
  "assets": {
    "texture:grass_meadow": {
      "files": ["textures/grass_meadow.albedo.png", "textures/grass_meadow.normal.png"],
      "recipeHash": "9f2c41aa",
      "generator": "grass@1",
      "time": "2026-11-30T15:00:00Z"
    }
  }
}
```

- Key = `<kind>:<id>` (`texture:...`, `world:geometry`, `world:lights`, `world:player`).
  The world editor has two steps over the whole world: `world:geometry` = terrain + every cave mesh
  ("Build Geometry"), `world:lights` = terrain light map + baked light in every cave mesh ("Build Lighting";
  its recipe input includes the geometry's hash, so rebuilding the geometry makes the lights stale).
- `recipeHash` = hash of everything the asset was generated from: its recipe entry, plus the inputs
  it depends on (the world geometry depends on all areas, lines, caves and the terrain types).
- `generator` = generator name + its version. Bumping a generator's version marks its assets stale.
- **Stale** = the recipe hash or the generator version no longer matches. The tools show stale assets and
  offer "regenerate stale" or "regenerate selected".
