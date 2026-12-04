# Project: Gothic-style open-world demo (JS + WebGPU, mobile)

## Goal
A small Gothic 1/2-inspired open-world demo running in the browser on mobile phones.
All content (terrain, textures, models, baked lighting) is created by our own generators and editors.
No third-party or hand-made assets. Content is generated AHEAD of time in our tools and exported
as files (images, meshes, binary data); the game only loads and renders them.

## About me
Master's student in computer graphics. I know the basics (pipeline, shaders, shadow maps).
Explain things plainly: no unexplained abbreviations or formulas, and give concrete examples.
Don't propose redundant work (e.g. the same test done on both CPU and GPU).

## Engine and projects (user decision)
- The codebase = the **engine** (runtime + tools + Node backend). The data = a **project**: a folder anywhere on
  disk with `project.json`, `recipes/`, `assets/` (docs/formats.md section 0). No project data in the engine repo;
  the local Gothic project lives in git-ignored `projects/gothic/`. New projects copy `templates/default/`
  (starter libraries + one-area world; the tests validate these recipes).
- Node backend (`server/api.js`): one open project; serves its `/assets/...` `/recipes/...`, `POST /api/save`,
  `/api/state` (engine state in git-ignored `.engine/state.json`: open project, recent list, last tool, graphics
  settings, per-tool view state), `/api/fs` (folder browser), `/api/project/open|new`, `/api/build` (Build Game:
  `server/buildGame.js`, see Commands). Used by Vite in dev (`server/vitePlugin.js`) and by `server/main.js` (`npm start`,
  serves `dist/`). Everything but reading project files / state: localhost only.
- Engine UI = ONE page (`index.html` + `apps/engine/`), neutral dark theme (`ui/tool.css` variables): File menu
  (New Project, Open Project, Open Recent, Save, Build Game), Window menu (show / hide the shown tool's
  windows), tabs (World Editor, Texture Lab, Model Lab, Settings page); File > Save shows * when unsaved (Ctrl+S). Tools are modules
  `mount(root, ctx)` -> { save, isModified, show, hide }, mounted on first open and kept alive; markup in
  `apps/<tool>/view.html`, CSS scoped under the tool's root class (`.tool-world-editor`, `.lab`, `.tool-model-lab`).
  Tools look up elements inside their root (`$` = root.querySelector), never globally; one shared GPU device.
- Windows = dock layout (user decision, `ui/dock.js`, `ctx.createDock`): columns split into rows (cells), no
  overlap, sizes are shares that always fill the area; several windows in a cell = pills; drag a pill onto a cell's
  middle (join) or edge (new row / column); splitters resize. Closing deletes the empty cell / column (space goes to
  the neighbors); reopening = old cell, else new row in its old column, else new column; empty layout = whole area. Each tool's layout is remembered in engine state `layouts.<tool>`.
  World Editor: Hierarchy, Viewport (select-mode/tool toolbar inside, hidden while playing), Details. Labs: list,
  Preview, Parameters. Engine windows in every tool (one instance, moved into the shown tool, `apps/engine/main.js`
  createEngineWindows): Texture Viewer (list left, several opened textures right), Buffer Viewer, Profiler (records
  the running game, `engine/game/running.js`; while recording every part of the frame is its own render pass
  (`renderer.splitPasses`): the GPU can only time whole passes, so normal play keeps them merged).
- Settings: graphics (render scale, render distance (ONE for terrain, caves and objects, user decision: separate
  distances left bare hills; 100..1000 m, default 500 m), terrain LOD (grid detail setting tried and dropped by the user: little
  gain; 0.5..2x), object LOD (= impostor distance scale, 0.5..2x; UI never says "impostor"), foliage distance, texture quality + far object quality (impostors; top mip levels left out when the world loads: Half =
  1/4 memory, Quarter = 1/16; ▶ Play reloads when they change); later shadows, dynamic lights) remembered by the engine, edited in
  File > Settings, same for all projects. Game settings (time of day + speed, walk / fly, fly speed) in memory
  only, edited in the game (F2). Both in `engine/game/settings.js`.

## Tech constraints
- Plain JavaScript (ES modules) + WebGPU only. No WebGL fallback, no game engine.
  Unsupported browser -> show a clear "WebGPU not supported" message.
  Targets: Chrome Android 12+, Safari iOS 26+, desktop Chrome/Edge/Safari/Firefox.
- Shaders in WGSL.
- Game target: mobile GPUs. Keep draw calls, overdraw and render passes low.
- Tools target: desktop browser only. They can be slow and heavy (high-quality bakes are fine).
- No Web Workers. Heavy generation/baking runs as GPU compute inside the tools.

## Tooling
- Vite as dev server + bundler. Dev dependencies: `vite`, `vitest`. Runtime dependency: `@dimforge/rapier3d-compat` (physics, user decision),
  `ktx2-encoder` 0.6.0 (tools only: Basis Universal encoder, user decision), `@electron/get` 5.1.0 (Build Game only:
  downloads the prebuilt Electron 45.4.1 per platform, user decision: desktop apps with Electron). Copied in: the official Basis Universal
  transcoder (`engine/vendor/basis/`, from three 0.180.0, Apache-2.0) for the game.
  - `npm run dev` runs `vite --host`, so a phone on the same Wi-Fi opens `http://<pc-ip>:5173`.
    (WebGPU needs a secure context: localhost is fine; for the phone use Vite's HTTPS
    option with a self-signed cert, e.g. `@vitejs/plugin-basic-ssl`.)
  - `.wgsl` files imported as strings with `?raw`; tiny `#include` helper for shared snippets.
- Math: `gl-matrix`. Allocate vectors/matrices once, reuse every frame.
  WebGPU clip-space depth is 0..1 (not -1..1); use `mat4.perspectiveZO`.
- Depth: `depth32float` with reversed Z (near = 1, far = 0) for precision over 2 km.
- Types: JSDoc + `jsconfig.json` with `checkJs`. No TypeScript build.
- Tests: Vitest for pure CPU logic (quadtree, frustum, BVH, RNG, file format read/write).

## Conventions
- 1 unit = 1 meter. Y is up. Right-handed (gl-matrix default).
- World covers x, z in [0, 2048]. Heights roughly 0..300 m.
- All randomness seeded, so a recipe + seed always regenerates the same asset.

## Content pipeline: tools -> files -> game
**All formats are specified in `docs/formats.md`. Keep it in sync with the code.**
Recipes: the project's `recipes/{textures,terrain-types,world,models}.json`. Validator: `gen/recipes/validate.js`.

### Tool requirements (from the user)
- Stale detection: recipe hash or generator version differs from the project's `assets/manifest.json`.
  World editor (user's decision, simpler than per-item steps): exactly TWO whole-world steps,
  "Build Geometry" (terrain, caves, objects, water) and "Build Lighting" (every static light into the terrain light
  map + the cave vertices, + horizon map). No partial/mask regeneration, no per-cave export.
  The texture lab still regenerates single / selected / stale textures.
- Exact parameters, explicit seeds: same recipe = same output. Nothing random without a seed in the recipe.
- Textures: a predefined list in `textures.json` (n grass, m rock, ... cave set) covering Gothic-like terrain.
- Curved outlines (user decision): area outlines and lines are smooth curves through their points (centripetal
  Catmull-Rom, `engine/math/curve.js`); a point `[x, z, 1]` is a sharp corner (V in the editor). Generators see the
  curves through `curvedWorld()` (`gen/recipes/curved.js`); the editor draws / hit-tests the same curves.
- Terrain generator input = `world.json`: polygon areas with a terrain type (shown as a color) and height
  points; heights interpolated inside each area, then blended between neighbors over `edge` meters;
  gaps get type + height interpolated from neighbors. Lines for paths/rivers. Uses the terrain textures.
- Caves: graphs (chambers {id, p, r} + tunnels {from, to, via}; tunnel radius = interpolated between its chambers'; no
  chamber floor setting; user decisions). Entrances are NOT listed: a tunnel crossing the ground is an entrance, built
  from its underground end up to the ground crossing; chambers / tunnel parts above the ground are not built. No cave textures: caves use the terrain
  textures of the AREA above them (lines/paths are surface-only), with each type's `underground`
  textures (only grass types -> dirt; moss etc. is fine), + the terrain slope rule for walls/ceilings.
  Stored per vertex at generation time (terrain generator `regionPass`).
- Editors edit the data (drag polygon points, assign types, place height points, edit cave graphs):
  NO freehand drawing/painting.
- Maps: Claude may author world.json files, but as ORIGINAL layouts in the Gothic spirit,
  never a copy of the real Gothic map.

### Saving and loading
- Each tool saves two things:
  1. **Recipe** (JSON): the generator parameters + manual edits, so the asset can be edited and regenerated.
  2. **Exported asset**: the generated result the game loads.
- Saving from the browser: the engine backend accepts `POST /api/save?path=...` (localhost only) and writes the
  file into the open project. Tools work only through the backend (dev server or `npm start`).
- `/assets/...` and `/recipes/...` = files of the open project, served from disk without caching.
- Generated assets are stored in the project (a built game must not require running the tools).
- File formats (simple, no parsing libraries):
  - Height/data maps: raw binary (`.bin`) with a small JSON header (size, format, range).
    Not PNG: browsers decode 16-bit PNG to 8 bits.
  - Color images (materials, impostor atlases): PNG/WebP, uploaded with `copyExternalImageToTexture`.
    GPU-compressed (user decision, Basis Universal): every exported texture / impostor atlas also gets a `.ktx2`
    (UASTC, mipmaps); the game transcodes it to ASTC (phones) / BC7 (desktop) / ETC2 at load (`engine/gpu/ktx2.js`):
    color + normal arrays 133 MB -> 33 MB. PNG = tools + fallback.
  - Meshes: own binary `.mesh` = header + interleaved vertex data + index data, laid out exactly as the
    GPU buffers, so loading = fetch + one `writeBuffer`. Includes per-vertex baked lighting terms.
  - World object placements: binary array (type, position, rotation, scale) + JSON for named objects.

## Terrain: heightmap + quadtree
- Heightmap 2049 x 2049 samples, 1 m apart. Generated in the world editor from `world.json`,
  exported as `.bin` (u16 with a height range). The game loads it into an `r16uint` texture (the file's own steps;
  shaders: `heightValue()` in common/frame.wgsl, frame.horizon.zw = lowest height, step) AND keeps
  a CPU `Float32Array` copy for collision, boxes and queries.
- Vertex shader reads heights with `textureLoad` (exact texel, no filtering). Every grid vertex at
  every level lands on a texel, so GPU heights match the CPU copy exactly.
- Quadtree: root 2048 m, smallest square 32 m (= 2 m per vertex, user decision for mobile: 1 m was too detailed), 7 levels.
  Everything that must meet the drawn ground uses the same 2 m triangles (`TERRAIN_STEP` in quadtree.js): physics
  heightfield, `heightTriangle` / `sampleTriangle` (cave rims), the cave field's ground, foliage placement. Lighting and
  texturing still read the 1 m heightmap per pixel.
  Split a square when `distance < size * 1.5`.
- Min/max height per square (min/max pyramid) for the frustum box test: exported or computed at load (cheap).
- Every selected square = one instance (corner x, z, size) of ONE shared 17x17 grid mesh,
  drawn with ONE instanced draw.
- Normal map exported by the world editor (1 m spacing).
- Cracks between levels: NO skirts (user decision: skirt walls stuck into cave entrances). After choosing the
  squares, the quadtree records per square side how many levels coarser the neighbor is (packed into the 4th
  instance float with the level); the vertex shader moves each in-between vertex of that side onto the
  previous coarse vertex (zero-size triangles, identical edge vertices on both sides = watertight; putting it
  on the coarse edge line left T-junction pinholes, found with the Hi-Z debug view). Neighbors differ by at
  most 1 level (tested).
- Terrain surface: splat map (which texture where) generated from the areas' terrain types;
  the textures themselves are images made in the texture lab.

## Objects: BVH (CPU) + occlusion/LOD (GPU)
- Static objects (trees, rocks, huts, caves) in a BVH on the CPU (`engine/world/bvh.js`, tested).
  Built at load from the placement file.
  - Flat `Float32Array`, depth-first order, 32 bytes/node (min xyz + first object, max xyz + object count);
    objects are reordered into leaf order, so every node covers one contiguous object range (a node fully
    inside the frustum = one range, no further walk). Left child = next node, right child index in a
    separate `Uint32Array`.
  - Median split along the longest axis, leaves <= 4 objects. SAH later if queries get slow.
  - Used for: frustum culling, collision, "what's near the player".
- Moving objects (NPCs, animals): separate flat list, tested brute force every frame.
- GPU side: one storage buffer with every object's transform, box, mesh type. Uploaded once.
- Dense forests (100k+ trees) -> per object: full mesh or impostor (user decision: no low-poly level).

### Culling pipeline, per frame (each test happens in exactly ONE place)
CPU:
1. Camera matrices; extract 6 frustum planes for the main view.
2. Quadtree walk -> terrain squares (frustum-culled) -> write instance buffer.
3. BVH walk to the leaves, testing boxes against the frustum.
   A node fully inside the frustum accepts its subtree without further tests.
   Output: list of object indices -> write to GPU ("candidates").
GPU:
4. Draw terrain (the big occluder: hills, cliffs).
5. Compute: build the Hi-Z pyramid from that depth (each level keeps the farthest depth of 4 texels).
6. Compute cull pass, one thread per candidate:
   Hi-Z occlusion test -> if visible, pick mesh or impostor by distance -> mesh: append ALL its clusters
   ((object << 12) | cluster) to its shading variant's list with one atomic add; impostor: append the object
   to the impostor list. The atomic adds are the instance counts of the indirect draws.
7. 4 indirect draws for all objects of all model types (user decision): one `drawIndirect` per mesh shading
   variant (opaque, cutout, triplanar; 192 vertices = one 64-triangle cluster per instance) + one
   `drawIndexedIndirect` for all impostors. All meshes are in ONE shared vertex + index buffer; the vertex shader
   reads its vertex itself ("vertex pulling"). The CPU never reads the counts back. Each list's start comes
   through a dynamic-offset uniform (no `indirect-first-instance` feature needed).
8. Sky, then debug overlay.
- When dynamic shadows are added: each cascade is a separate render from the sun's view and needs its
  own caster list (casters off-screen can throw shadows into view). The same BVH walk then also tests
  each cascade box and outputs one list per cascade. Those lists get LOD only, no Hi-Z
  (camera depth says nothing about whether an object's shadow is visible).
- Occluders: the terrain + the cave clusters visible last frame (caves use two-phase culling, see Caves). Later:
  two-phase for objects too, so huts/rocks also occlude.

### Impostors
- Far trees drawn as pre-rendered pictures on quads: an upright quad facing the camera in xz (2 nearest of 8
  side pictures) + a flat quad with the picture from above (fades in when looking down). One atlas per variant.
- Baked in the model lab: albedo + normal + depth, so they are lit at runtime by the day/night lighting.
- Full mesh closer than `impostorFrom` (trees 120 m), impostor beyond. Crossfade to hide popping: later if needed.
- Mobile caveat: leaf cut-outs use `discard`, which hurts tile GPUs; keep foliage overdraw low.

### Caves (status 6, user decisions)
- Walls + ceilings (user decisions): multi-level noise (lumps, ribs, bumps), all scaled by the local radius (bigger
  halls = bigger features), weight walls 0.7, ceilings 1, floors 0 (flat, walkable); ceilings only inward (never higher); caveField.wgsl `wallNoise`.
- Build Geometry: ONE mesh for all caves from a 2 m "rock" field (user decisions: 0.5 m, then 1 m were too many triangles for phones; more detail on strong GPUs could be generated at runtime later) (below the ground AND outside the cave, the meeting
  edge rounded over 2 m = the ground bends into each opening); nothing above the ground; NO LOD meshes, no collars,
  no terrain vertex matching (those broke the terrain LOD before: never force terrain squares to full detail).
- Openings: the terrain drops pixels by a 2D hole mask (32 m tiles, 0.25 m samples; only squares over such tiles use
  the discard pipeline); the cave mesh reaches 60 cm further (strip 2 cm under the terrain + a 0.6 m skirt hanging from its edge) and lies on the terrain. Strip vertices
  (rim weight) follow the terrain AS DRAWN at its current LOD (`drawnHeight` in common/terrainGround.wgsl, from the
  square covering each hole tile) and use the terrain's look there.
- Rendering: 64-triangle clusters tagged by chamber / tunnel; two-phase occlusion culling (user decision): last frame's
  visible clusters are drawn with the terrain, Hi-Z built, every cluster tested, newly visible drawn right away. So
  inside a cave its walls hide other caves, far parts of the cave and objects outside.

## Lighting: day/night cycle with baked terms (baked in the tools, exported)
Final light = `sunColor(t) * sunVisibility * N.L  +  skyColor(t) * skyVisibility  +  localLight * flicker`
(t = time of day). Terms are baked separately so the time of day can change.
- Terrain (world editor bake, exported):
  - Horizon map at 2 m spacing (1025 x 1025): for 8 or 16 directions, the highest terrain angle
    seen in that direction. Runtime: sun visible if the sun's elevation > horizon angle in the sun's
    direction (blend the 2 nearest directions, soft fade over a few degrees).
  - Sky visibility derived from the same horizon angles, plus object footprints (trees, huts) darkening it.
- Objects (model lab bake): per-vertex sky visibility stored in the `.mesh` file (no lightmaps / UV unwrapping).
- Static local lights (torches, campfires): baked per vertex in the world editor (they depend on placement);
  flicker factor animated at runtime.
- Dynamic objects: light probes. Outdoors a 2D grid above the terrain (~every 8 m);
  in caves/huts placed by hand. Each stores sky visibility per direction as
  L1 spherical harmonics (4 numbers) + local light RGB. Exported by the world editor.

## Tool UI conventions (user rule)
- Labels follow game-engine standards, Title Case for actions: Save (`*` = unsaved changes, Ctrl+S),
  Build Geometry, Build Lighting, Export Selected, Export Missing Textures, ▶ Play / ■ Stop.
- Status: "Up to date" / "Outdated" (texture/model) or "Needs rebuild" (world steps) / "Not exported" / "Not built",
  "Modified" for unsaved edits. Never internal words (stale, recipe, ok).
- Mode/tool buttons show the name + shortcut as a `<kbd>` badge (Move [W]); tooltips say "Name (key)".
- Game debug panel (F3): stat names like engines (FPS, Frame time (CPU), Draw calls, Frustum culled, Occluded, Visible);
  settings grouped under Camera / Terrain LOD / Culling / Visualize, legends in small text.

## Rendering defaults
- Forward rendering, as few render passes as possible.
- Render resolution = CSS size x min(devicePixelRatio, render scale); render scale = graphics setting, default 2
  (user decision: 1.5 looked soft on ~3x phone screens).
- Distance + height fog in every shader (hides far LOD and the world edge). Fog color = the sky's color in that
  direction (`skyColor` in common/fog.wgsl, also used by sky.wgsl): at the render distance everything dissolves into the sky.
- Sky: fullscreen triangle after opaque geometry, only where depth is still the far plane.
- In the running game: Debug panel (F3, open by default, `engine/debug/debugPanel.js`): stats (FPS, CPU / GPU ms, GPU memory = tracked textures +
  buffers summed, JS heap where the browser reports it,
  vertices, triangles, compute invocations; no fragment count: WebGPU can't) + visualize switches (culling, LOD
  levels, grid (also cave triangle edges), region colors, minimap, BVH nodes / object bounds within a distance range). Game Settings (F2) =
  fullscreen window over the game (Esc closes; movement ignored while open).
  (candidates / after occlusion / per LOD); top-down quadtree map (2D canvas).

## Planned later (not decided in detail yet)
- Dynamic shadows: 2 cascaded shadow maps for the sun (near range) + cube shadow map for the player's torch.
- Many dynamic lights: clustered lighting (compute bins lights into a 3D screen grid).
- Water: done (see status 9). Later maybe: Gerstner vertex waves, refraction, planar reflection.
- Sun: lens flare + light shafts. DONE: sun glare (user request): looking into the sun by day (not behind the hills
  from the camera: horizon map on the CPU; not underground / under water) -> frame.sunDir.w 0..1 (`FrameUniforms.updateGlare`):
  sky.wgsl draws the sun brighter + wider, `toDisplay` brightens the whole view. No extra pass.
- Player: Gothic-style third-person walker (collisions: Rapier character controller, see status 12).

## Camera
- Game: free-fly debug camera. Touch: left half = move stick, right half = look.
  Desktop: WASD + mouse look (pointer lock), Shift = fast.
- Tools: orbit camera (around a model) and top-down pan/zoom (world editor).
- Controllers share one interface: `update(dt, input)` writes position + orientation into the camera.

## Project structure
One repo, one `package.json`, one Vite config with several pages (Vite "multi-page app").
Shared code in `engine/`; generators in `gen/` (tools only); one folder per app in `apps/`.

```
index.html                 the engine page (File menu, tool tabs; apps/engine/ = shell code)
package.json               scripts: dev, build (whole engine), start, test
server/                    Node backend: api.js (project files, save, state), vitePlugin.js (dev), main.js (npm start)
templates/default/         recipes copied into a new project
vite.config.js             multi-page inputs, path aliases, save plugin
jsconfig.json              same aliases for editor hints

engine/                    shared runtime (game AND tools)
  gpu/                     device + canvas setup, buffer/texture helpers, readback, shader #include
  core/                    frame loop, input
  math/                    aabb, frustum, seeded rng (on top of gl-matrix)
  camera/                  camera, fly / orbit / top-down controllers
  io/                      readers (+ writers, used by tools) for .bin, .mesh, placement files
  world/                   CPU state + queries, no GPU calls: heightmap copy, quadtree, BVH
  render/                  terrain pass, Hi-Z, cull pass, object pass, sky, debug overlay
  shaders/                 .wgsl; common/ = fog, lighting, noise snippets

gen/                       generators + bakers (GPU compute). Used ONLY by tools.
  terrain/                 heightmap generation, sculpt brushes, normals, min/max pyramid
  materials/               procedural surface generators -> images
  models/                  trees, rocks, huts -> meshes (+ LODs)
  caves/                   density field -> mesh
  bake/                    horizon map, sky visibility, per-vertex AO, local lights, probes, impostor atlas
  scatter/                 object placement rules (forests, rock fields)

ui/                        shared tool UI (plain DOM): panels, sliders, color pickers,
                           recipe load/save, export, undo stack

apps/
  engine/                  the shell: menu, tabs, dialogs (folder browser, settings); mounts the tools
  game/                    standalone game page (engine/game/game.js full screen). Imports engine only.
  texture-lab/             material recipes -> preview -> export images
  (model-lab/ below is built: recipes/models.json of the project, generators gen/models/)
  model-lab/               tree/rock/hut recipes -> preview (orbit, LODs, impostor) -> bake -> export
  world-editor/            areas/height points/lines/caves/lights editing, build geometry,
                           lighting bake -> export

projects/                  (git-ignored) local projects, e.g. projects/gothic/
  recipes/                 JSON: world, materials, models (source of truth for editing)
  assets/                  exported files the game loads (.bin, .mesh, .png/.webp)

tests/                     Vitest: quadtree, frustum, BVH, RNG, io round-trips
```

### Import rules
- `apps/game` imports only `engine` (+ fetches the project's `/assets`). Keeps the mobile bundle small.
- Tool apps may import `engine`, `gen`, `ui`. Apps never import from each other, except the shell
  (`apps/engine`) which lazily imports each tool's `mount`.
- `gen` may import `engine`. Never `apps` or `ui`.
- `engine` imports nothing project-specific.
- Path aliases: `@engine`, `@gen`, `@ui`.

## Status / plan
1. DONE: formats (`docs/formats.md`, `engine/io/`, example recipes, validator + tests).
2. DONE: game renderer: quadtree terrain (one instanced draw, crack-free edges without skirts, frustum culling), sky, fog,
   fly camera (touch + desktop), debug overlay + top-down quadtree map.
   Loads the terrain exported by the world editor.
3. DONE: texture lab (`apps/texture-lab/`): 4 GPU compute generators (`gen/materials/shaders/`:
   grass, soil, stones, rock) + shared finish pass (normals, AO). Parameter definitions in
   `gen/materials/schemas.js` drive validation, UI and hashing. Live preview (lit / channels, tiled),
   "Select all" checkbox at the top of the list, Export Selected -> PNGs (own encoder `engine/io/png.js`) + manifest.
4. DONE: world editor (`apps/world-editor/`): 2D map editor (areas, height points, lines, cave graphs,
   lights, ...; drag/insert/delete points, undo/redo, problems list) + ▶ 3D play view (engine renderer).
   Terrain generator `gen/terrain/` (height model in JS, 3 GPU passes in row bands).
   Top bar: "Build Geometry" (heightmap u16 + splat u8x4 + objects + water, manifest
   `world:geometry`) and "Build Lighting" (lights.json + horizon map, manifest `world:lights`,
   depends on the geometry hash). Badges: "Geometry: Up to date / Needs rebuild / Not built", same for Lighting.
   Debug: `editor.store` / `editor.app` / `editor.geometry` in the browser console.
   Map controls (user's choice): LEFT mouse = action of the active tool; Q select, W move, E rotate, R scale
   (sticky: a tool stays active until another tool key or toolbar button),
   RIGHT/middle mouse = pan only, wheel = zoom. Selection modes 1 objects / 2 edges /
   3 vertices. New points (user rule, no double-click anywhere): edge mode, select an edge, T: an orange point slides
   along it with the mouse, click / Enter keeps it, Esc cancels (caves: a new chamber splitting the tunnel). Caves, vertex mode, a chamber selected, T: a new
   chamber (same y and radius) + tunnel follows the mouse (orange point + dashed line), click / Enter adds, Esc cancels. New shapes
   finish with Enter or a click on the first point. Edge / vertex mode show and edit ONLY the objects selected in object mode (user rule;
   `editableIds()` in geometry.js, a selected collection = its members); nothing selected = nothing editable.
   Object-mode click (user rule): anywhere INSIDE an area's outline / on a line's width / on a point or chamber
   selects it (lights/players/empties, chambers, lines, tunnels before areas, smaller areas before bigger); clicking
   again near the same spot cycles through everything there. Nothing selected: any object (or height point) can be
   clicked; something selected: only its descendants (any depth) + height points of it / descendant areas, a click
   on nothing of those deselects (`selectionScope()` in map.js; rectangles follow the same rule). The panel shows a
   clicked height point's height / x / z at the top. Scale tool: red X / green Z arrows at the pivot; dragging one
   scales along that axis only (distance along the axis from the pivot). Move tool: the same X / Z arrows (move along
   one axis) + a blue Y arrow (up on screen) when only cave chambers / area height points are selected: drags their
   height (0.1 m per px, Ctrl = whole meters). Vertex mode on a cave: every chamber labelled with its height. Select tool: click, drag = rectangle (Shift adds, Ctrl removes). Object mode picks by
   closest edge (click) / any edge touching the rectangle; edge mode selects edges touching the
   rectangle anywhere. W/E/R: drag anywhere transforms the selection (press on unselected = select it
   first), X/Z axis lock, Ctrl snap, Esc cancels. Draggable pivot (default = average of selected points).
   `geometry.js`: key strings for every point/edge + spatial grid index (`engine/math/spatialGrid.js`,
   32 m cells, rebuilt lazily after edits) for all hit tests and rectangle queries.
   Rotate/scale change x/z only (chamber y and radii stay).
   Height points follow their area's shape: dragging corners/edges re-places unselected height points with mean value
   coordinates taken at drag start (`meanValueCoordinates` in `engine/math/polygon.js`, `heightFollowers` in map.js).
   Child objects (user rule): height points and lights are OBJECTS, not vertices. Object mode is level by
   level: a click selects a top-level object; while an object or one of its children is selected, its
   children (height points, objects parented to it) can be clicked directly. Vertex mode skips them.
5. DONE: game terrain uses the textures: `engine/render/terrainSurface.js` loads all layers into two
   texture arrays (albedo, normal) with compute-generated mipmaps (`engine/gpu/mipmaps.js`); missing
   images fall back to the layer's region color. Shader: nearest splat texel at a noise-wobbled position,
   2 layers per pixel, height-based blend, normal map, AO. Debug toggle "region colors only".
   Planar top-down projection: steep cliffs stretch (triplanar/biplanar = later).
   Texture memory: 2 arrays x 20 layers x 512² ≈ 56 MB; consider 256 on weak phones.
6. DONE (rebuilt): caves, see the Caves section and docs/formats.md 3.3 + `world/caves.json`. The old approach
   (per-cave meshes, matched terrain holes + collars, cave LODs, forced full-detail squares) was removed first; don't
   bring it back. Generator `gen/caves/caveGenerator.js` (+ `surfaceNets.js`, `shaders/caveField.wgsl`): field
   (GPU) -> surface nets (triangles face the air per grid edge, non-folding diagonal) -> cut where the cave distance OR
   the 2D hole mask says opening -> outer strip moved onto the terrain along normals -> clusters per part ->
   `world/caves.mesh` + `world/caveHoles.bin` + `world/caves.json` (v2). Build Lighting bakes the cave vertices.
   Game: `engine/render/cavePass.js`, `cave.wgsl`, `caveCull.wgsl`; terrain holes in `terrainPass.js` (setHoles,
   discard pipeline), shared terrain code `engine/shaders/common/terrainGround.wgsl`; foliage skips openings, scatter
   drops objects within 1 m of one. Physics: 64 m chunks with an opening = triangle meshes cut along the mask
   (`cutTerrain`), + the cave mesh collider. Tests: tests/caves.test.js. Cave scatter (`gen/scatter/caveScatter.js`,
   terrain-types.json `caveScatter`: mushrooms / stones on floors, roots on ceilings, darkness by depth; nothing at
   openings). Debug Grid = triangle edges, same look on terrain (cell sides + diagonal) caves and objects (corner = vertex_index % 3 -> barycentric lines), `withGrid` in common/color.wgsl; model lab
   preview: Grid button.
   Hi-Z fix (also objects): pixel -> texel via the texel's pixel size (uv x level size missed the last texel).
7. DONE: lighting. One shading function `engine/shaders/common/lighting.wgsl` (shade(): sun + sky
   [scaled by "daylight"] + daytime bounce light (user request: terrain shadows too dark; sun color x 0.15, full in shadow, outdoors only, gone at night) + baked local light + dynamic lights + constant ambient, no shadows) used by terrain and caves.
   Caves use normal maps (top projection for region textures, triplanar for the slope texture).
   Models: uv-mapped surfaces (bark, cut wood, cards) normal-mapped per pixel without mesh tangents (object.wgsl
   `bumpUv`: surface directions of u and v from screen-space derivatives), rocks triplanar, both at strength 1.6.
   Dynamic lights: uniform array of 8 in the frame bind group (`FrameUniforms.setLights`); light 0 =
   the torch at the camera (`engine/core/torch.js`, L key, on-screen button in the game).
   Static lights: world.json `lights`, placed in the world editor, baked by `gen/lights/bake.js`
   (terrain light map patches in world/lights.json, cave vertices). Parenting: any object can have a
   `parent`; object-mode transforms move all descendants (`geometry.withDescendants`).
   "y follows parent" (any object with a height: lights, player, caves; `apps/world-editor/parentHeight.js`,
   `yFromParent` / `yOffset`, docs/formats.md 3.5): after every finished edit (store `hooks.settle`, not
   during drags) and after Build Geometry, y = parent height at x, z + offset (cave parent: closest cave-graph
   point; area/line parent: terrain; light/player parent: its y). Disabled without a parent. A cave is measured at its
   first chamber; an edit that changes the cave's own chambers (vs the undo snapshot) keeps them and updates `yOffset`
   instead of shifting every chamber (bug: editing chamber 0's y moved all the others).
   Hierarchy list (left panel): tree by parent, foldable (`store.collapsed`), name + type only (no colors /
   badges), clicking a row switches to object mode, one "+ Add" menu; the selected
   object becomes the new object's parent. Grouping kinds: `empty` (position only) and `collection` (folder,
   no position; on the map its members count as top-level; skipped for y-follows-parent). Object-mode
   clicks on the same spot cycle through every object there (`MapView.objectCandidates`).
   Player start: kind `player` (world.json `players`, max 1, p = feet, yaw degrees, 0 = north), exported to
   `assets/world/player.json` on Save; the game and the editor's ▶ Play start there (■ stops back to the map).
8. IN PROGRESS: nature models + foliage, plan and model list in `docs/models.md` (user decisions: runtime grass
   field around the camera, scatter rules per terrain type + hand placement, trees = branches + alpha cards,
   culling first with placeholders, then the model lab).
   DONE milestone 1 (culling): placeholder models (`gen/models/placeholder.js`, `npm run make:placeholder-models`,
   recipe `recipes/models.json`), scatter rules in terrain-types (`gen/scatter/scatter.js`, run by
   Build Geometry -> `world/objects.{json,bin}`), BVH frustum walk (CPU) -> candidates -> Hi-Z pyramid
   (`engine/render/hiz.js`, farthest depth per 2x2) -> cull compute (`objectCull.wgsl`: the object's BVH box (not the sphere: it reached into caves) -> screen rect ->
   Hi-Z level with <= 2x2 texels, LOD by distance, atomic append) -> one indirect draw per shading variant over
   64-triangle clusters of all models (shared buffers, `buildMeshPool` in objectPass.js) + one for all impostors.
   Renderer: with objects, pass 1 terrain + caves, compute Hi-Z + cull, pass 2 objects + sky.
   Debug overlay: objects in the world / frustum culled / occluded / drawn (meshes + impostors, async readback),
   "Occlusion culling" toggle, "BVH nodes" + "Object bounds" (colored by result, no depth test), "Hi-Z mip N"
   picture bottom-left (`engine/shaders/hizDebug.wgsl`); "Freeze culling" freezes the GPU cull result too.
   DONE model lab phases 1-3 (details + next steps in `docs/models.md`): `apps/model-lab/` edits
   `recipes/models.json` (generators `gen/models/`: tree, rock, wood, plant; `variants` = seed + k),
   live preview with the game's object shader, "Generate textures" for the textures the models need
   (bark/card/rings generators, `use: "object"` textures), export mesh + impostor atlases + `models/models.json` +
   `models/textures.json`. Scatter rules name model groups. Game: object.wgsl opaque / cutout (alpha cards) /
   triplanar (rocks), wind sway. Model lab user decisions: parametric branching, 2D card generators,
   simple wind.
   DONE triangle budgets (user decisions, see docs/models.md): shared detail rule `gen/models/detail.js` + per-model
   `detail` parameter + budget warning. No mesh LODs (user decision: tried and removed): full mesh + impostor only.
   DONE impostors (user decision, final: per VARIANT, 8 side pictures + 1 top, 64 px each in a 576 x 64 atlas;
   upright side quad facing the camera in xz blending the 2 nearest sides + flat top quad, only one drawn: side below 52.5° elevation, top from 52.5° (no fade);
   ALL impostors in ONE draw call); LOD 1 removed (only full mesh + impostor), trunk holes fixed
   (see docs/models.md). DONE: mesh draw calls independent of the model count: one shared vertex + index buffer,
   clusters of 64 triangles (model lab sorts triangles along a Z-order curve, `gen/models/clusters.js`), 3 mesh
   draws + 1 impostor draw (was ~45 + 1). Later: per-cluster culling (frustum + facing) in the cull pass.
   DONE farm (user decisions: wheat = runtime foliage on a field texture; walk-in buildings with open doorways;
   fence gaps where paths cross; windmill sails turn): texture generators `planks`, `thatch`, `cloth`, `plaster`,
   card shape `wheat`, soil debris `furrows`; model generators `building` (house / barn / mill, `gen/models/building.js`),
   `furniture`, `prop`, `fence` (`gen/models/farm.js`, boxes from `gen/models/shapes.js`). Hand-placed models: world
   editor kind `model` (world.json `models`, footprint on the map, yaw = front direction). Build Geometry
   (`gen/scatter/placed.js`): placed models on the highest ground under them, furniture by the building group's
   `furnish` rules (corner / wall / center + chairs, doorway kept free), fence sections along areas whose terrain type
   has `fence`, scatter + grass kept out of buildings (splat painted `path_dirt`). Terrain types `field` (field_soil +
   wheat foliage, bales, ONE scarecrow per field: terrain type `single`) and `pasture` (meadow, no trees, fenced). Sails: vertex flag 4 + model spinY/Z.
   Tests: tests/placed.test.js.
   Later: object shadows (shadow maps), third-person player.
10. DONE: ground foliage (card colors matched to their ground textures' average color, user request; user decisions: grows by ground TEXTURE, alpha cards, grass + ferns + flowers; then: generate only in view, radius 150 m (debug slider), thinner with distance).
   Rules per terrain texture in textures.json (`foliage`, edited in the texture lab), copied into world/layers.json
   by Build Geometry. Game: `engine/render/foliagePass.js`: nothing stored; every frame a compute pass
   (`foliagePlace.wgsl`, one thread per 1 m world cell of the rectangle covering what the view sees within the
   radius (`viewRect`), cells that cannot be in view exit at once; the radius is the real 3D distance (flying high = no
   foliage); up to 8 hashed candidates per cell, so tufts
   never slide) picks rules from the splat map; density full up to 15 m then 15/distance, fades over the last quarter
   of the radius; each tuft grows from size 0 where it first appears to full size 20% closer (no popping), tufts that
   appear far away are up to 1.4x bigger (fixed per tuft); skips slopes > 40° and tufts out of view; appends tufts +
   indirect count; ONE drawIndirect (`foliage.wgsl`: per rule shape "tuft" = 3 crossed card quads or "rosette" =
   5 fronds leaning out (ferns), alpha test, up-facing normal, wind). Distance = a density BUDGET (3/m² at 15 m, falling
   with 1/distance; tall plants get more, up to 4x), so sparse woodland foliage is as far out as meadow grass.
   Mushrooms (`gen/models/mushroom.js`, cap textures from the texture lab's `cap` generator: brown, red spotted,
   pale) in the woods (scatter) and caves; cave ceiling roots (`gen/models/roots.js`). Caves: terrain-types.json
   `caveScatter` rules in terrain-types.json are kept but unused while caves are removed.
   Water edge: rules with `shore: true` (reeds, cattails) x the shore map (`gen/water/shore.js`, world/shore.bin).
9. DONE: water (user decisions: rivers = `depth` above the bed, waterfalls automatic where the surface drops steeply;
   lake waves = lighting only; blend + depth tint, no refraction pass; ripples/foam from the texture lab).
   Recipe: area `water { height, waves }`, line `water { depth, speed, reverse }` (editor: area / line panels; map
   shows lakes in blue and river flow arrows). Build Geometry -> `gen/water/water.js` -> `world/water.{json,mesh}`
   (one mesh, one draw call, `engine/render/waterPass.js` + `water.wgsl`, drawn last, blended). Scatter skips spots
   under lakes. Texture `use: "water"` (generator `water`); terrain arrays now hold only `use: "terrain"` textures
   (`terrainTextureList`). Lake waves move with `waves` (3 layers, up to ~3 m/s swell). River falls: `fall` per
   vertex, foam fades in/out, streak stretch baked into v, sheet narrowed to the gorge + pushed 1.5 m off the face. Triangles sorted lowest first
   + water writes depth (blended): depth keeps nearer water in front from every side, sort handles the view from above. Under water: `frame.water` (CPU lookup
   `engine/world/waterSurface.js`) switches applyFog to murky underwater fog, sky to water color, surface from below.

11. DONE: day cycle (user decisions: sky + sun + terrain shadows, no object shadows yet; 24 real min per day + debug
   slider/speed). `engine/world/dayCycle.js` (tested): sun rises east 4:00, south at noon (60° peak), sets west
   20:00 (user: night starts late; twilight to ~21:30); colors keyed by sun elevation (night / twilight / golden hour / day); at night the moon is the light
   (`frame.sunDir/sunColor`), stars in sky.wgsl (`frame.fog.w`). Terrain shadows: horizon map (`gen/bake/horizon.js`,
   GPU, Build Lighting) 1025² x 8 directions u8 (world/horizon.{json,bin}, 2 RGBA planes), frame bind group
   bindings 2-4; `skyAt()` in lighting.wgsl: sun visible if elevation > horizon angle in the sun's direction (2
   nearest of 8 blended, soft edge), sky visibility = mean(1 - sin(angle)). Baked static lights flicker (`flicker()`).
   Game Settings (F2): Time of day slider, Speed (paused/1x/10x/60x), Time stat.
12. DONE: collisions with the Rapier physics library (user decision after the own kinematic code failed in the game:
   `@dimforge/rapier3d-compat` 0.21.0, pinned, a RUNTIME dependency; WASM embedded, the game bundle grows by ~1.7 MB
   gzipped). `engine/physics/physics.js`: `createPhysics()`; terrain = 64 m chunks as Rapier heightfields (heights
   column by column: index = x step * (z cells + 1) + z step), (caves removed: no holes) object colliders from models.json (capsule -> Rapier
   capsule turned onto its axis, hull -> convex hull, mesh -> triangle mesh); `finish()` after adding everything.
   Player = Rapier kinematic character controller (capsule r 0.45 h 1.9, eyes 1.75; climbs up to 50°, slides from
   55°, autostep 0.4 m, snap to ground 0.5 m, slides along walls); we only set the wished velocity, gravity, jump.
   Tests: tests/physics.test.js (heightfield matches the heightmap, straight walk < 1 cm sideways, slope / steep
   wall / jump, tree capsule, cave hole). Game: Walk mode (default, `WalkController`, Space jump, on-screen Jump on
   touch) (F or Game Settings). Model colliders: `gen/models/collider.js` (+ `hull.js`): trees/logs/stumps =
   trunk capsules, rocks = hull, big mushroom = stem capsule + cap hull, plants/small mushrooms/roots = none;
   recipe `collider` {type auto/none/capsule/box/hull/mesh, radius, height, fit}; model lab Collider section +
   orange wireframe.

13. DONE: engine core restructure (user decisions above: projects, Node backend, single-page shell with tool tabs,
   remembered state, graphics vs game settings, debug/profiling tool). The world editor's ▶ Play runs the full game
   (`engine/game/game.js` + `loadWorld.js`: walk/fly, physics) on the EXPORTED files; the loaded game is kept while
   assets/manifest.json is unchanged. Render distances: quadtree `select(..., maxDistance)`, cull shader `maxDistance`,
   fog closes in over the last 30% of the terrain distance (`frame.debug.w`). Build Game: DONE (see Commands).

## Commands
- `npm run dev`: dev server (HTTPS, self-signed) on port 5173; engine at `/`, standalone game at `/apps/game/`.
  Phones open `/apps/game/` directly (user rule: the engine page never redirects): a start screen with the graphics
  settings (shared form `engine/game/graphicsForm.js`, remembered on the device in localStorage, defaults the first
  time) + ▶ Start, then the game with Game Settings / Debug as in the engine.
- `npm run build` + `npm start`: the built engine at http://localhost:5173 (plain HTTP, localhost only).
- File > Build Game: a dialog (`apps/engine/buildDialog.js`, user request): pick platforms (Windows / Linux / macOS /
  phones + browsers; last choice remembered), Build runs in the background (POST /api/build {targets}, the dialog polls
  GET /api/build: weighted step progress incl. Electron downloads), result + Open Folder (POST /api/reveal). Only the
  chosen platforms' old results are replaced. Android (user request: native app, offline): `server/buildAndroid.js` uses
  Android Studio's SDK (aapt2, d8, zipalign, apksigner, android.jar) + a JDK, no Gradle: one Java activity = full-screen
  WebView on https://appassets.androidplatform.net/ answered from the APK's assets/game (game.pack stored
  uncompressed); no WebGPU adapter in that WebView -> the app serves the files on localhost:8087 itself and opens Chrome
  (+ its own Play screen to go back). Debug-signed (~/.android/debug.keystore). Tested on the Android 11 emulator
  (GAME_ANDROID_MIN_SDK=30 only for that): page from assets, fallback to Chrome, server OK; no GPU there. (`server/buildGame.js` + `buildApps.js` + `archive.js`): `<project>/build/` = `web/` (installable web app
  for phones: manifest + procedural icons, host on HTTPS + Add to Home Screen; user decision) + desktop apps with Electron
  (user decision): `windows/<Name>/<Name>.exe`, `linux/<name>-linux-x64.tar.gz`, `macos/<name>-macos-{arm64,x64}.zip`
  (unsigned). Electron's prebuilt zips get resources/app (main.js: app:// scheme serving the web build); archives
  written in Node (zip entries copied raw: Mac links / modes kept). `GAME_SELFTEST=1 <app>` loads the page hidden and
  prints WebGPU / pack status. The web part: the game page (apps/game bundled by Vite, relative paths) + `game.pack`
  (user decision: ALL assets in one file, `engine/io/pack.js`: table of contents + bytes; PNGs with a .ktx2 twin left
  out; the page downloads it while the settings are shown, with progress, then answers fetch('/assets/...') from it,
  released after loading; no pack = files one by one as in dev) + launchers: "Play (Windows).bat" (a PowerShell static server on localhost:8080, nothing to install),
  play.sh (python3), README.txt. Any static server serving the folder root works (the game fetches /assets/...).
- Tools free their big GPU data when another tool's tab is shown (hide/show): the texture lab keeps only the shown
  texture on the GPU, the model lab drops its texture arrays + preview meshes (user bug: +100 MB in the game).
- `npm test`: runs Vitest through `scripts/vitest.js` (fixes a Windows drive-letter casing bug:
  plain `vitest` fails with "Cannot read properties of undefined (reading 'config')").
