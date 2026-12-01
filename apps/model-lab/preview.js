// Model lab 3D preview: the game's object shader (engine/shaders/object.wgsl) on a small patch of
// forest floor, with the game's sky and sun. Orbit: drag = turn, wheel = zoom.

import { FrameUniforms } from '@engine/render/frame.js';
import { ObjectPass, SHADINGS } from '@engine/render/objectPass.js';
import { SkyPass } from '@engine/render/skyPass.js';
import { DEPTH_FORMAT } from '@engine/render/terrainPass.js';
import { Camera } from '@engine/camera/camera.js';
import { MeshBuilder } from '@gen/models/meshBuilder.js';
import { IMPOSTOR_HEIGHT, IMPOSTOR_WIDTH } from '@gen/models/impostor.js';
import { generateMipmaps, mipCount } from '@engine/gpu/mipmaps.js';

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
    this.items = []; // { vertex, index, count, format, shading, slot }
    this.showImpostors = false;
    this.impostorCount = 0;
    // per item: bounding sphere + impostor layer (the impostor shader reads these)
    this.models = device.createBuffer({ size: MAX_ITEMS * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.depth = null;

    // per item: instance (position, yaw, scale, model 0) + visible list [item] + list start
    this.instances = device.createBuffer({ size: MAX_ITEMS * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.visible = device.createBuffer({ size: MAX_ITEMS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.visible, 0, Uint32Array.from({ length: MAX_ITEMS }, (_, i) => i));
    this.listInfo = device.createBuffer({ size: MAX_ITEMS * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const slots = new Uint32Array((MAX_ITEMS * SLOT) / 4);
    for (let i = 0; i < MAX_ITEMS; i++) slots[(i * SLOT) / 4] = 0; // base 0: instance i -> visible[i] via the instance index below
    device.queue.writeBuffer(this.listInfo, 0, slots);
    this.drawGroup = device.createBindGroup({
      layout: this.objects.drawLayout,
      entries: [
        { binding: 0, resource: { buffer: this.instances } },
        { binding: 1, resource: { buffer: this.visible } },
        { binding: 2, resource: { buffer: this.listInfo, size: 16 } },
        { binding: 3, resource: { buffer: this.models } },
      ],
    });

    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, y: e.clientY, yaw: this.orbit.yaw, pitch: this.orbit.pitch };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.orbit.yaw = this.drag.yaw - (e.clientX - this.drag.x) * 0.008;
      this.orbit.pitch = Math.max(-0.2, Math.min(1.45, this.drag.pitch + (e.clientY - this.drag.y) * 0.006));
    });
    canvas.addEventListener('pointerup', () => (this.drag = null));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.orbit.distance = Math.max(1, Math.min(400, this.orbit.distance * Math.exp(e.deltaY * 0.001)));
    }, { passive: false });

    const loop = (now) => {
      this.render(now / 1000);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  setTextures(surface, groundLayer) {
    this.objects.setTextures(surface);
    this.groundLayer = groundLayer;
    this.ground = this.upload(groundMesh(groundLayer, 40), 'opaque');
  }

  /**
   * Show these meshes side by side (variants), each `spacing` meters apart along x.
   * @param {{ mesh: import('@engine/io/mesh.js').MeshData, shading: string }[]} list
   */
  setModels(list, spacing) {
    this.showImpostors = false;
    for (const it of this.items) {
      it.vertex.destroy();
      it.index.destroy();
    }
    this.items = list.slice(0, MAX_ITEMS - 1).map((m) => this.upload(m.mesh, m.shading));
    const data = new ArrayBuffer(MAX_ITEMS * 32);
    const f = new Float32Array(data);
    const u = new Uint32Array(data);
    f[4] = 1; // ground: item 0, scale 1
    // models (objects.wgsl Model, 48 bytes): all variants use the group's impostor (layer 0, the first variant's sphere)
    const models = new Float32Array(MAX_ITEMS * 12);
    list.slice(0, MAX_ITEMS - 1).forEach((m, i) => {
      const x = (i - (list.length - 1) / 2) * spacing;
      f.set([x, 0, 0, 0, 1], (i + 1) * 8);
      u[(i + 1) * 8 + 5] = i + 1; // model = item
      if (m.sphere) models.set([...m.sphere, ...(m.impostorSphere ?? m.sphere), 1e9, 0], (i + 1) * 12);
    });
    this.device.queue.writeBuffer(this.instances, 0, data);
    this.device.queue.writeBuffer(this.models, 0, models);
  }

  /**
   * Show impostors instead of the meshes: the group's atlas (raw RGBA), used by every shown variant.
   * @param {{ color: Uint8Array, normal: Uint8Array }[]} atlases
   */
  setImpostors(atlases) {
    const { device } = this;
    this.impostorTextures?.albedo.destroy();
    this.impostorTextures?.normal.destroy();
    const make = () =>
      device.createTexture({
        size: [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT, atlases.length],
        format: 'rgba8unorm',
        mipLevelCount: mipCount(IMPOSTOR_WIDTH),
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST,
      });
    const t = { albedo: make(), normal: make() };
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

  upload(mesh, shading) {
    const { device } = this;
    const vertex = device.createBuffer({ size: Math.max(16, mesh.vertexData.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertex, 0, mesh.vertexData);
    const bytes = Math.max(4, Math.ceil(mesh.indices.byteLength / 4) * 4);
    const index = device.createBuffer({ size: bytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const padded = new Uint8Array(bytes);
    padded.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
    device.queue.writeBuffer(index, 0, padded);
    return { vertex, index, count: mesh.indices.length, format: mesh.indices instanceof Uint16Array ? 'uint16' : 'uint32', shading: Math.max(0, SHADINGS.indexOf(shading)) };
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
      this.depth = this.device.createTexture({ size: [w, h], format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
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
    if (this.objects.textureGroup) {
      pass.setBindGroup(2, this.objects.textureGroup);
      const all = [this.ground, ...(this.showImpostors ? [] : this.items)].filter(Boolean);
      for (let s = 0; s < SHADINGS.length; s++) {
        all.forEach((it) => {
          if (it.shading !== s) return;
          const item = it === this.ground ? 0 : this.items.indexOf(it) + 1;
          pass.setPipeline(this.objects.pipelines[s]);
          pass.setBindGroup(1, this.drawGroup, [0]);
          pass.setVertexBuffer(0, it.vertex);
          pass.setIndexBuffer(it.index, it.format);
          pass.drawIndexed(it.count, 1, 0, 0, item); // first instance = item -> visible[item] = item
        });
      }
      if (this.showImpostors && this.objects.impostorGroup) {
        // the game's impostor pipeline: one quad per item, no vertex buffer
        pass.setPipeline(this.objects.pipelines[SHADINGS.length]);
        pass.setBindGroup(1, this.drawGroup, [0]);
        pass.setBindGroup(2, this.objects.impostorGroup);
        pass.setIndexBuffer(this.objects.quadIndex, 'uint16');
        this.items.forEach((_, i) => pass.drawIndexed(6, 1, 0, 0, i + 1));
      }
    }
    this.sky.draw(pass);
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
