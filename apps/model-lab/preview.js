// Model lab 3D preview: the game's object shader (engine/shaders/object.wgsl) on a small patch of
// forest floor, with the game's sky and sun. Orbit: drag = turn, wheel = zoom.

import { FrameUniforms } from '@engine/render/frame.js';
import { CLUSTER_TRIANGLES, MODEL_FLOATS, ObjectPass, SHADINGS, buildMeshPool, writeModel } from '@engine/render/objectPass.js';
import { SkyPass } from '@engine/render/skyPass.js';
import { DEPTH_FORMAT } from '@engine/render/terrainPass.js';
import { Camera } from '@engine/camera/camera.js';
import { MeshBuilder } from '@gen/models/meshBuilder.js';
import { IMPOSTOR_HEIGHT, IMPOSTOR_WIDTH } from '@gen/models/impostor.js';
import { generateMipmaps, mipCount } from '@engine/gpu/mipmaps.js';
import { createShaderModule } from '@engine/gpu/shaders.js';

const SLOT = 256;
const MAX_ITEMS = 9; // ground + up to 8 variants side by side

export class ModelPreview {
  /**
   * @param {GPUDevice} device
   * @param {HTMLCanvasElement} canvas
   */
  constructor(device, canvas) {
    this.device = device;
    this.canvas = canvas;
    this.context = /** @type {GPUCanvasContext} */ (canvas.getContext('webgpu'));
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.frame = new FrameUniforms(device);
    this.objects = new ObjectPass(device, this.format, this.frame); // only its pipelines + layouts are used
    this.sky = new SkyPass(device, this.format, this.frame);
    this.camera = new Camera();
    this.camera.near = 0.05;
    this.orbit = { yaw: 0.6, pitch: 0.25, distance: 25, target: [0, 6, 0] };
    // Drawn like the game: item 0 = the ground, items 1.. = the shown variants. All their meshes in one shared
    // buffer (buildMeshPool), one draw per shading variant over their clusters, one draw for the impostors.
    this.ground = null; // { mesh, shading }
    this.items = []; // { mesh, shading, sphere, impostorSphere }
    this.showImpostors = false;
    /** the engine shell sets this: no rendering while another tool's tab is shown */
    this.isActive = () => true;
    this.pool = null;
    this.lists = null; // per shading variant: { start, count } in `visible`; impostors: { start, count }
    this.models = device.createBuffer({ label: 'model lab models', size: MAX_ITEMS * MODEL_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.instances = device.createBuffer({ label: 'model lab instances', size: MAX_ITEMS * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.listInfo = device.createBuffer({ label: 'model lab draw lists', size: 4 * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.visible = null;
    this.drawGroup = null;
    this.depth = null;
    // collider wireframe (gen/models/collider.js colliderLines), drawn on top
    this.lineVertex = null;
    this.lineCount = 0;
    this.showCollider = true;
    const lineModule = createShaderModule(device, 'debugLines.wgsl');
    this.lineLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] });
    this.lineColor = device.createBuffer({ label: 'model lab line color', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.lineColor, 0, new Float32Array([1, 0.55, 0.1, 1]));
    this.lineGroup = device.createBindGroup({ layout: this.lineLayout, entries: [{ binding: 0, resource: { buffer: this.lineColor } }] });
    this.linePipeline = device.createRenderPipeline({
      label: 'collider lines',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.frame.layout, this.lineLayout] }),
      vertex: { module: lineModule, entryPoint: 'vs', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: lineModule, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'line-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
    });

    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, y: e.clientY, yaw: this.orbit.yaw, pitch: this.orbit.pitch };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.orbit.yaw = this.drag.yaw + (e.clientX - this.drag.x) * 0.008;
      this.orbit.pitch = Math.max(-0.2, Math.min(1.45, this.drag.pitch + (e.clientY - this.drag.y) * 0.006));
    });
    canvas.addEventListener('pointerup', () => (this.drag = null));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.orbit.distance = Math.max(1, Math.min(400, this.orbit.distance * Math.exp(e.deltaY * 0.001)));
    }, { passive: false });

    const loop = (now) => {
      if (this.isActive()) this.render(now / 1000); // not while another tool is shown
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  setTextures(surface, groundLayer) {
    this.objects.setTextures(surface);
    this.groundLayer = groundLayer;
    this.ground = { mesh: groundMesh(groundLayer, 40), shading: 'opaque' };
    this.rebuild();
  }

  /**
   * Show these meshes side by side (variants), each `spacing` meters apart along x.
   * @param {{ mesh: import('@engine/io/mesh.js').MeshData, shading: string }[]} list
   */
  setModels(list, spacing) {
    this.showImpostors = false;
    this.items = list.slice(0, MAX_ITEMS - 1);
    const data = new ArrayBuffer(MAX_ITEMS * 32);
    const f = new Float32Array(data);
    const u = new Uint32Array(data);
    f[4] = 1; // ground: item 0, scale 1
    this.items.forEach((m, i) => {
      const x = (i - (this.items.length - 1) / 2) * spacing;
      f.set([x, 0, 0, 0, 1], (i + 1) * 8);
      u[(i + 1) * 8 + 5] = i + 1; // model = item
    });
    this.device.queue.writeBuffer(this.instances, 0, data);
    this.rebuild();
  }

  /**
   * Collider wireframes of the shown items (same x offsets as setModels).
   * @param {number[][]} lines  per item: line segments in model space (colliderLines)
   * @param {number} spacing
   */
  setColliders(lines, spacing) {
    const all = [];
    lines.slice(0, MAX_ITEMS - 1).forEach((segs, i) => {
      const x = (i - (Math.min(lines.length, MAX_ITEMS - 1) - 1) / 2) * spacing;
      for (let k = 0; k < segs.length; k += 3) all.push(segs[k] + x, segs[k + 1], segs[k + 2]);
    });
    this.lineVertex?.destroy();
    this.lineVertex = null;
    this.lineCount = all.length / 3;
    if (!all.length) return;
    this.lineVertex = this.device.createBuffer({ label: 'model lab collider lines', size: all.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.lineVertex, 0, new Float32Array(all));
  }

  /** Shared mesh buffers, model records and draw lists for the ground + the shown items. */
  rebuild() {
    if (!this.ground) return;
    const { device } = this;
    const all = [this.ground, ...this.items];
    this.pool?.vertices.destroy();
    this.pool?.indices.destroy();
    this.pool = buildMeshPool(device, all.map((m) => m.mesh));
    // models (objects.wgsl Model): variant i uses impostor layer i (its own pictures)
    const mdata = new ArrayBuffer(MAX_ITEMS * MODEL_FLOATS * 4);
    const mf = new Float32Array(mdata);
    const mu = new Uint32Array(mdata);
    all.forEach((m, i) => {
      const sphere = m.sphere ?? [0, 0, 0, 1];
      writeModel(mf, mu, i, { sphere, impostorSphere: m.impostorSphere ?? sphere, impostorFrom: Infinity, impostorLayer: Math.max(0, i - 1), range: this.pool.ranges[i], shading: m.shading });
    });
    device.queue.writeBuffer(this.models, 0, mdata);
    // lists: per shading variant every cluster of every item with it ((item << 12) | cluster), then the impostors
    const entries = [];
    this.lists = SHADINGS.map((name) => {
      const start = entries.length;
      all.forEach((m, i) => {
        if ((m.shading ?? 'opaque') !== name) return;
        for (let c = 0; c < this.pool.ranges[i].clusterCount; c++) entries.push((i << 12) | c);
      });
      return { start, count: entries.length - start };
    });
    const impostors = { start: entries.length, count: this.items.length };
    for (let i = 1; i <= this.items.length; i++) entries.push(i);
    this.lists.push(impostors);
    this.visible?.destroy();
    this.visible = device.createBuffer({ label: 'model lab visible clusters', size: Math.max(16, entries.length * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.visible, 0, Uint32Array.from(entries));
    const slots = new Uint32Array(SLOT); // 4 slots of 256 bytes
    this.lists.forEach((l, k) => (slots[(k * SLOT) / 4] = l.start));
    device.queue.writeBuffer(this.listInfo, 0, slots);
    this.drawGroup = device.createBindGroup({
      layout: this.objects.drawLayout,
      entries: [
        { binding: 0, resource: { buffer: this.instances } },
        { binding: 1, resource: { buffer: this.visible } },
        { binding: 2, resource: { buffer: this.listInfo, size: 16 } },
        { binding: 3, resource: { buffer: this.models } },
        { binding: 4, resource: { buffer: this.pool.vertices } },
        { binding: 5, resource: { buffer: this.pool.indices } },
      ],
    });
  }

  /**
   * Show impostors instead of the meshes: one atlas (raw RGBA) per shown variant, in order.
   * @param {{ color: Uint8Array, normal: Uint8Array }[]} atlases
   */
  setImpostors(atlases) {
    const { device } = this;
    this.impostorTextures?.albedo.destroy();
    this.impostorTextures?.normal.destroy();
    const make = (label) =>
      device.createTexture({
        label,
        size: [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT, atlases.length],
        format: 'rgba8unorm',
        mipLevelCount: mipCount(IMPOSTOR_WIDTH),
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST,
      });
    const t = { albedo: make('model lab impostor albedo'), normal: make('model lab impostor normal') };
    atlases.forEach((a, i) => {
      device.queue.writeTexture({ texture: t.albedo, origin: [0, 0, i] }, a.color, { bytesPerRow: IMPOSTOR_WIDTH * 4 }, [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT]);
      device.queue.writeTexture({ texture: t.normal, origin: [0, 0, i] }, a.normal, { bytesPerRow: IMPOSTOR_WIDTH * 4 }, [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT]);
    });
    generateMipmaps(device, t.albedo);
    generateMipmaps(device, t.normal);
    this.impostorTextures = t;
    this.objects.setImpostors(t);
    this.showImpostors = true;
  }

  /** Point the orbit at a box (min xyz, max xyz). */
  frame_(bounds, count, spacing) {
    const h = bounds[4] - bounds[1];
    const w = Math.max(bounds[3] - bounds[0], bounds[5] - bounds[2]) + (count - 1) * spacing;
    this.orbit.target = [0, bounds[1] + h * 0.45, 0];
    this.orbit.distance = Math.max(2, Math.max(h, w) * 1.05);
  }

  render(time) {
    const c = this.canvas;
    const w = Math.max(1, Math.round(c.clientWidth * devicePixelRatio));
    const h = Math.max(1, Math.round(c.clientHeight * devicePixelRatio));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    if (!this.depth || this.depth.width !== w || this.depth.height !== h) {
      this.depth?.destroy();
      this.depth = this.device.createTexture({ label: 'model lab depth', size: [w, h], format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
    const o = this.orbit;
    const cam = this.camera;
    cam.aspect = w / h;
    cam.yaw = o.yaw;
    cam.pitch = -o.pitch;
    const fwd = [Math.sin(o.yaw) * Math.cos(o.pitch), -Math.sin(o.pitch), -Math.cos(o.yaw) * Math.cos(o.pitch)];
    cam.position.set([o.target[0] - fwd[0] * o.distance, o.target[1] - fwd[1] * o.distance, o.target[2] - fwd[2] * o.distance]);
    cam.update();
    this.frame.update(cam, time, {});
    this.frame.setLights([]);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0.5, 0.6, 0.7, 1], storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
    });
    pass.setBindGroup(0, this.frame.bindGroup);
    if (this.objects.textureGroup && this.drawGroup && this.lists) {
      pass.setBindGroup(2, this.objects.textureGroup);
      for (let s = 0; s < SHADINGS.length; s++) {
        // with impostors shown, only the ground (item 0) is drawn as a mesh: its clusters come first in its list
        const count = this.showImpostors ? (this.ground.shading === SHADINGS[s] ? this.pool.ranges[0].clusterCount : 0) : this.lists[s].count;
        if (!count) continue;
        pass.setPipeline(this.objects.pipelines[s]);
        pass.setBindGroup(1, this.drawGroup, [s * SLOT]);
        pass.draw(CLUSTER_TRIANGLES * 3, count); // 192 vertices per cluster, like the game
      }
      if (this.showImpostors && this.objects.impostorGroup && this.items.length) {
        // the game's impostor pipeline: 2 quads (12 indices) per item, no vertex buffer
        pass.setPipeline(this.objects.pipelines[SHADINGS.length]);
        pass.setBindGroup(1, this.drawGroup, [SHADINGS.length * SLOT]);
        pass.setBindGroup(2, this.objects.impostorGroup);
        pass.setIndexBuffer(this.objects.quadIndex, 'uint16');
        pass.drawIndexed(12, this.items.length);
      }
    }
    this.sky.draw(pass);
    if (this.showCollider && this.lineVertex) {
      pass.setPipeline(this.linePipeline);
      pass.setBindGroup(1, this.lineGroup);
      pass.setVertexBuffer(0, this.lineVertex);
      pass.draw(this.lineCount);
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
}

/** A round patch of forest floor (radius r meters), texture repeating every 2 m. */
function groundMesh(layer, r) {
  const b = new MeshBuilder();
  const c = b.vertex([0, 0, 0], [0, 1, 0], [0, 0], { layer, ao: 1 });
  const ring = b.vertexCount;
  for (let k = 0; k <= 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    b.vertex([x, 0, z], [0, 1, 0], [x / 2, z / 2], { layer, ao: 1 });
  }
  for (let k = 0; k < 48; k++) b.triangle(c, ring + k + 1, ring + k);
  return b.build();
}
