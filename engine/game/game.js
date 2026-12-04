// The game: loads the open project's exported world, then walks / flies through it. Used by the World
// Editor's ▶ Play and by the standalone game page (apps/game/).
//
//   const game = await Game.load(gpu, container, { onProgress });   // creates its canvas + HUD in `container`
//   game.start({ p: [x, y, z], yaw });  game.stop();  game.destroy();
//
// Keys while running: WASD / mouse (walk or fly), Space jump, F walk <-> fly, L torch, F2 game settings (window),
// F3 debug panel (stats + visualize, open by default), Esc closes the settings window (while it is open the game
// keeps running but ignores movement keys). The profiler, texture and buffer viewers are engine windows. Everything the game creates on the GPU is destroyed by destroy() (engine/gpu/tracker.js owner).

import { MIN_SQUARE, TerrainQuadtree } from '../world/quadtree.js';
import { advanceHours, dayLight } from '../world/dayCycle.js';
import { Camera } from '../camera/camera.js';
import { FlyController } from '../camera/flyController.js';
import { EYE_HEIGHT, WalkController } from '../camera/walkController.js';
import { Input } from '../core/input.js';
import { Torch } from '../core/torch.js';
import { extractPlanes } from '../math/frustum.js';
import { configureCanvas } from '../gpu/device.js';
import { destroyOwned, setOwner } from '../gpu/tracker.js';
import { QuadtreeMap } from '../render/debug/quadtreeMap.js';
import { Profiler } from '../debug/profiler.js';
import { DebugPanel } from '../debug/debugPanel.js';
import { debugView, gameSettings, graphics } from './settings.js';
import { loadWorld } from './loadWorld.js';
import { GameMenu } from './gameMenu.js';
import { running } from './running.js';
import './game.css';

const WORLD_SIZE = 2048;
let instances = 0;

export class Game {
  /**
   * @param {{ device: GPUDevice, format: GPUTextureFormat }} gpu
   * @param {HTMLElement} container  the game fills it (canvas + on-screen buttons)
   * @param {{ onProgress?: (text: string) => void }} [options]
   */
  static async load(gpu, container, { onProgress = () => {} } = {}) {
    const owner = `game ${++instances}`;
    const prev = setOwner(owner);
    const root = document.createElement('div');
    root.className = 'game';
    const canvas = document.createElement('canvas');
    canvas.className = 'game-view';
    root.append(canvas);
    container.append(root);
    try {
      const context = configureCanvas(gpu.device, canvas);
      const world = await loadWorld({ device: gpu.device, context, format: gpu.format }, onProgress);
      return new Game(gpu, root, canvas, world, owner);
    } catch (err) {
      root.remove();
      destroyOwned(owner);
      throw err;
    } finally {
      setOwner(prev);
    }
  }

  /** @private use Game.load */
  constructor(gpu, root, canvas, world, owner) {
    this.gpu = gpu;
    this.root = root;
    this.canvas = canvas;
    this.owner = owner;
    this.heightmap = world.heightmap;
    this.surface = world.surface;
    /** @type {import('../render/renderer.js').Renderer} */
    this.renderer = world.renderer;
    this.physics = world.physics;
    this.playerStart = world.player;
    this.quadtree = new TerrainQuadtree(this.heightmap, { rootSize: WORLD_SIZE, minSize: MIN_SQUARE });
    this.camera = new Camera();
    this.fly = new FlyController();
    this.character = this.physics.createCharacter();
    this.walk = new WalkController(this.character);
    this.input = new Input(canvas);
    this.input.enabled = false;
    this.torch = new Torch();
    this.profiler = new Profiler(this.renderer.timer);
    /** GPU frame times since the last stats refresh (ms) */
    this.gpuRecent = [];
    this.renderer.timer.onSample = (sample) => {
      this.profiler.addGpu(sample);
      if (this.gpuRecent.length < 1000) this.gpuRecent.push(sample.total);
    };
    this.planes = new Float32Array(24);
    this.planeCount = 0;
    this.squares = new Float32Array(this.renderer.terrain.maxSquares * 4);
    this.squareCount = 0;
    this.running = false;
    this.raf = 0;
    this.lastMode = gameSettings.mode;
    // frame statistics for the debug tool (FPS etc.), averaged over ~0.25 s
    this.fps = { frames: 0, cpu: 0, since: performance.now(), value: 0, cpuMs: 0, gpuMs: NaN };
    this.lastFrameStart = 0;
    // the debug camera stays above the ground, except inside a cave's box (so you can fly in)
    const caveBounds = this.renderer.caves.bounds;
    const inCave = (x, z) => caveBounds.some((b) => x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5]);
    this.flyWorld = { size: WORLD_SIZE, groundAt: (x, z) => (inCave(x, z) ? -Infinity : this.heightmap.sample(x, z)) };
    // no sun glare with the camera underground (in a cave)
    this.renderer.frame.groundAt = (x, z) => this.heightmap.sample(x, z);
    this.buildHud();
    this.keys = new AbortController();
    addEventListener('keydown', (e) => this.onKey(e), { signal: this.keys.signal });
  }

  buildHud() {
    const button = (cls, label, key, title, onClick) => {
      const b = document.createElement('button');
      b.className = cls;
      b.title = `${title} (${key})`;
      b.innerHTML = `${label} <kbd>${key}</kbd>`;
      b.addEventListener('click', onClick);
      return b;
    };
    const bar = document.createElement('div');
    bar.className = 'game-hud';
    bar.append(
      button('', 'Game Settings', 'F2', 'Time of day, walk / fly', () => this.toggleMenu()),
      button('', 'Debug', 'F3', 'Stats and debug views', () => this.debug.toggle()),
    );
    this.torchButton = button('game-torch', 'Torch', 'L', 'Torch on / off', () => this.toggleTorch());
    this.jumpButton = document.createElement('button');
    this.jumpButton.className = 'game-jump';
    this.jumpButton.textContent = 'Jump';
    this.jumpButton.addEventListener('touchstart', () => (this.walk.jumpPressed = true), { passive: true });
    this.jumpButton.addEventListener('click', () => (this.walk.jumpPressed = true));
    this.root.append(bar, this.torchButton, this.jumpButton);
    this.menu = new GameMenu(this.root);
    this.debug = new DebugPanel(this, this.root);
    this.map = new QuadtreeMap(WORLD_SIZE, this.root);
    this.showTorch();
  }

  toggleTorch() {
    this.torch.toggle();
    this.showTorch();
  }

  showTorch() {
    this.torchButton.classList.toggle('off', !this.torch.on);
    this.torchButton.firstChild.textContent = this.torch.on ? 'Torch: on ' : 'Torch: off ';
  }

  toggleMenu() {
    this.menu.toggle();
    if (this.menu.open) document.exitPointerLock?.();
  }

  /** The fullscreen game settings window is open: no movement input. */
  windowOpen() {
    return this.menu.open;
  }

  /** @param {KeyboardEvent} e */
  onKey(e) {
    if (!this.running || e.repeat || /** @type {HTMLElement} */ (e.target).closest?.('input, select, textarea')) return;
    if (e.code === 'KeyF') gameSettings.mode = gameSettings.mode === 'walk' ? 'fly' : 'walk';
    else if (e.code === 'KeyL') this.toggleTorch();
    else if (e.code === 'F2') this.toggleMenu();
    else if (e.code === 'F3') this.debug.toggle();
    else if (e.code === 'Escape' && this.menu.open) this.menu.toggle();
    else return;
    e.preventDefault();
  }

  /**
   * Start (or restart) playing.
   * @param {{ p: number[], yaw?: number } | null} [spawn]  feet position + yaw in degrees (0 = north);
   *   default: the project's player start, else above the middle of the world
   */
  start(spawn) {
    const s = spawn ?? this.playerStart;
    const cam = this.camera;
    if (s) {
      cam.position.set([s.p[0], s.p[1] + EYE_HEIGHT, s.p[2]]);
      cam.yaw = ((s.yaw ?? 0) * Math.PI) / 180;
      cam.pitch = 0;
    } else {
      cam.position.set([WORLD_SIZE / 2, this.heightmap.sample(WORLD_SIZE / 2, WORLD_SIZE / 2) + 60, WORLD_SIZE / 2]);
      cam.pitch = -0.2;
    }
    this.character.place([cam.position[0], cam.position[1] - EYE_HEIGHT, cam.position[2]]);
    this.lastMode = gameSettings.mode;
    this.root.hidden = false;
    this.input.reset();
    this.input.enabled = true;
    running.game = this;
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const tick = (now) => {
      if (!this.running) return;
      const dt = Math.min((now - last) / 1000, 0.1); // a background tab or a breakpoint must not throw the camera across the world
      last = now;
      this.frame(dt, now / 1000);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (running.game === this) running.game = null;
    cancelAnimationFrame(this.raf);
    this.input.enabled = false;
    this.input.reset();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.root.hidden = true;
  }

  /** Stop and free everything (GPU resources, physics, listeners, DOM). */
  destroy() {
    this.stop();
    this.keys.abort();
    this.input.dispose();
    this.renderer.timer.destroy();
    this.physics.destroy();
    destroyOwned(this.owner);
    this.root.remove();
  }

  frame(dt, time) {
    const prevOwner = setOwner(this.owner); // GPU resources made during the frame (depth buffer on resize, ...)
    const t0 = performance.now();
    const interval = this.lastFrameStart ? t0 - this.lastFrameStart : 0;
    this.lastFrameStart = t0;
    const { camera, renderer } = this;
    this.resizeCanvas();
    camera.aspect = this.canvas.width / this.canvas.height;

    // move: walk (physics) or fly; not while a window covers the game
    const blocked = this.windowOpen();
    if (blocked && this.input.enabled) this.input.reset();
    this.input.enabled = !blocked;
    this.input.poll();
    const walking = gameSettings.mode === 'walk';
    this.jumpButton.hidden = !walking || !('ontouchstart' in window);
    if (walking) {
      if (this.lastMode !== 'walk') this.character.place([camera.position[0], camera.position[1] - EYE_HEIGHT, camera.position[2]]); // land where the fly camera was
      this.walk.update(dt, this.input, camera);
    } else {
      this.fly.speed = gameSettings.flySpeed;
      this.fly.update(dt, this.input, camera, this.flyWorld);
    }
    this.lastMode = gameSettings.mode;
    camera.update();
    const t1 = performance.now();

    // terrain squares (CPU quadtree), unless culling is frozen (debug)
    if (!debugView.freezeCulling) {
      this.planeCount = extractPlanes(camera.viewProj, this.planes);
      this.squareCount = this.quadtree.select(camera.position, this.planes, this.planeCount, graphics.terrainLod, this.squares, graphics.renderDistance);
      renderer.setTerrainSquares(this.squares, this.squareCount);
    }
    const t2 = performance.now();

    // time of day: runs on its own (24 real minutes per day); the game settings slider jumps to a time
    gameSettings.timeOfDay = advanceHours(gameSettings.timeOfDay, dt, gameSettings.timeSpeed);
    renderer.frame.setDayLight(dayLight(gameSettings.timeOfDay));
    renderer.frame.viewDistance = graphics.renderDistance;
    renderer.frame.update(camera, time, debugView);
    renderer.frame.setLights(this.torch.lights(camera.position));
    const o = renderer.objects.settings;
    o.occlusion = debugView.occlusion;
    o.showBvh = debugView.showBvh;
    o.showObjectBoxes = debugView.showObjectBoxes;
    o.lodScale = graphics.impostorScale;
    o.maxDistance = graphics.renderDistance;
    renderer.caves.settings.occlusion = debugView.occlusion;
    renderer.caves.settings.maxDistance = graphics.renderDistance;
    renderer.foliage.radius = graphics.foliageDistance;
    renderer.near = camera.near;
    // GPU timestamps only while someone looks at them (profiler recording, debug stats shown)
    renderer.timer.enabled = this.profiler.recording || this.debug.open;
    renderer.splitPasses = this.profiler.recording; // each part of the frame its own GPU time (a little slower)
    renderer.render(this.planes, this.planeCount, { cullObjects: !debugView.freezeCulling });
    const t3 = performance.now();

    this.map.visible = debugView.showMap;
    this.map.draw(this.squares, this.squareCount, camera);
    this.menu.refresh(time);
    this.debug.update(time);


    const total = performance.now() - t0;
    this.profiler.record({ 'Frame interval': interval || undefined, 'Frame (CPU total)': total, 'Physics + camera': t1 - t0, 'Terrain LOD': t2 - t1, 'Render (CPU)': t3 - t2 });
    const f = this.fps;
    f.frames++;
    f.cpu += total;
    if (t0 - f.since > 250) {
      f.value = (f.frames * 1000) / (t0 - f.since);
      f.cpuMs = f.cpu / f.frames;
      const g = this.gpuRecent.sort((a, b) => a - b);
      f.gpuMs = g.length ? g[g.length >> 1] : NaN; // median
      g.length = 0;
      f.frames = 0;
      f.cpu = 0;
      f.since = t0;
    }
    setOwner(prevOwner);
  }

  /** Render resolution = CSS size x min(devicePixelRatio, render scale). */
  resizeCanvas() {
    const ratio = Math.min(devicePixelRatio, graphics.renderScale);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * ratio));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * ratio));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Numbers for the debug panel. */
  stats() {
    const c = this.renderer.counts();
    return { fps: this.fps.value, cpuMs: this.fps.cpuMs, gpuMs: this.fps.gpuMs, gpuSupported: this.renderer.timer.supported, ...c };
  }
}
