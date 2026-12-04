// Runs texture generators on the GPU.
//
//   generator shader (grass/soil/stones/rock/bark/card/rings/water/cap/planks/thatch/cloth/plaster) -> surface buffer (albedo + height) + roughness
//                                          (+ coverage buffer for cards)
//   finish shader                             -> texture A (albedo, height; cards: alpha) + texture B (normal, roughness, AO)
//
// The two textures stay on the GPU for the live preview; read() copies them back for export.

import lib from './shaders/lib.wgsl?raw';
import grass from './shaders/grass.wgsl?raw';
import soil from './shaders/soil.wgsl?raw';
import stones from './shaders/stones.wgsl?raw';
import rock from './shaders/rock.wgsl?raw';
import finish from './shaders/finish.wgsl?raw';
import bark from './shaders/bark.wgsl?raw';
import card from './shaders/card.wgsl?raw';
import rings from './shaders/rings.wgsl?raw';
import water from './shaders/water.wgsl?raw';
import cap from './shaders/cap.wgsl?raw';
import planks from './shaders/planks.wgsl?raw';
import thatch from './shaders/thatch.wgsl?raw';
import cloth from './shaders/cloth.wgsl?raw';
import plaster from './shaders/plaster.wgsl?raw';
import { ALPHA_GENERATORS, BARK_STYLES, CARD_SHAPES, DEBRIS, hexToRgb, resolveParams } from './schemas.js';

/** Shader + how its parameters go into the P[0..3] uniform slots (must match the shader comments). */
const GENERATORS = {
  grass: {
    source: grass,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.density, p.dryness, p.bladeLength, p.bladeWidth, ...hexToRgb(p.soilColor), 0],
  },
  soil: {
    source: soil,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.debrisAmount, p.moss, p.wetness, DEBRIS.indexOf(p.debris), ...hexToRgb(p.mossColor), 0],
  },
  stones: {
    source: stones,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.stoneSize, p.stoneDensity, 0, 0, ...hexToRgb(p.gapColor), 0],
  },
  rock: {
    source: rock,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.crackDensity, p.layering, p.moss, p.wetness, ...hexToRgb(p.mossColor), 0],
  },
  bark: {
    source: bark,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, BARK_STYLES.indexOf(p.style), p.columns, p.stretch, p.depth, ...hexToRgb(p.crackColor), p.lichen, ...hexToRgb(p.lichenColor), 0],
  },
  card: {
    source: card,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.count, p.size, p.spread, p.bend, ...hexToRgb(p.stemColor), p.dryness, ...hexToRgb(p.accentColor), CARD_SHAPES.indexOf(p.shape)],
  },
  cap: {
    source: cap,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.spotSize, p.spotCells, p.spots, 0, ...hexToRgb(p.spotColor), 0, ...hexToRgb(p.rimColor), 0],
  },
  water: {
    source: water,
    pack: (p) => [...hexToRgb(p.foamColor), p.ripples, p.choppiness, p.bubbles, p.colorVariation, 0],
  },
  planks: {
    source: planks,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.boards, p.grain, p.knots, p.weathering, ...hexToRgb(p.gapColor), p.joints, ...hexToRgb(p.weatherColor), 0],
  },
  thatch: {
    source: thatch,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.rows, p.strands, p.age, 0, ...hexToRgb(p.darkColor), 0],
  },
  cloth: {
    source: cloth,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.threads, p.coarseness, p.stains, 0, ...hexToRgb(p.stainColor), 0],
  },
  plaster: {
    source: plaster,
    pack: (p) => [...hexToRgb(p.baseColor), p.colorVariation, p.lumps, p.cracks, p.straw, p.dirt, ...hexToRgb(p.dirtColor), 0, ...hexToRgb(p.strawColor), 0],
  },
  rings: {
    source: rings,
    pack: (p) => [...hexToRgb(p.woodColor), p.colorVariation, p.rings, p.cracks, p.rim, 0, ...hexToRgb(p.ringColor), 0, ...hexToRgb(p.barkColor), 0],
  },
};

const AO_AMOUNT = 4;

/**
 * @typedef {object} GeneratedTexture
 * @property {number} size
 * @property {GPUTexture} a  albedo.rgb + height
 * @property {GPUTexture} b  normal.xy + roughness + AO
 */

export class TextureGenerator {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    /** @type {Map<string, GPUComputePipeline>} */
    this.pipelines = new Map();
    this.finishPipeline = device.createComputePipeline({
      label: 'texture finish',
      layout: 'auto',
      compute: { module: this.compile('finish', finish), entryPoint: 'main' },
    });
  }

  compile(label, code) {
    const module = this.device.createShaderModule({ label, code });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) console[m.type === 'error' ? 'error' : 'warn'](`${label}.wgsl ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    return module;
  }

  pipelineFor(name) {
    let p = this.pipelines.get(name);
    if (!p) {
      const gen = GENERATORS[name];
      if (!gen) throw new Error(`unknown generator "${name}"`);
      p = this.device.createComputePipeline({
        label: `texture ${name}`,
        layout: 'auto',
        compute: { module: this.compile(name, lib + '\n' + gen.source), entryPoint: 'main' },
      });
      this.pipelines.set(name, p);
    }
    return p;
  }

  /**
   * @param {{ generator: string, params: object }} entry  one texture from textures.json
   * @param {number} size
   * @param {GeneratedTexture} [reuse]  textures of the same size to overwrite (live editing)
   * @returns {GeneratedTexture}
   */
  generate(entry, size, reuse) {
    const { device } = this;
    const params = resolveParams(entry.generator, entry.params);
    const pipeline = this.pipelineFor(entry.generator);

    const cfg = device.createBuffer({ label: 'texture lab config', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(cfg, 0, new Uint32Array([size, params.seed >>> 0, 0, 0]));
    const packed = new Float32Array(16);
    packed.set(GENERATORS[entry.generator].pack(params));
    const paramBuf = device.createBuffer({ label: 'texture lab params', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(paramBuf, 0, packed);
    const surface = device.createBuffer({ label: 'texture lab surface', size: size * size * 16, usage: GPUBufferUsage.STORAGE });
    const rough = device.createBuffer({ label: 'texture lab roughness', size: size * size * 4, usage: GPUBufferUsage.STORAGE });
    const withAlpha = ALPHA_GENERATORS.has(entry.generator);
    const alpha = device.createBuffer({ label: 'texture lab alpha', size: withAlpha ? size * size * 4 : 16, usage: GPUBufferUsage.STORAGE });

    const fin = new ArrayBuffer(16);
    new Uint32Array(fin, 0, 2).set([size, withAlpha ? 1 : 0]);
    new Float32Array(fin, 8, 2).set([params.bumpiness, AO_AMOUNT]);
    const finBuf = device.createBuffer({ label: 'texture lab finish params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(finBuf, 0, fin);

    if (reuse && reuse.size !== size) (reuse.a.destroy(), reuse.b.destroy()); // the old size is not used again
    const out = reuse && reuse.size === size ? reuse : { size, a: this.makeTexture(size, `${entry.id} albedo + height`), b: this.makeTexture(size, `${entry.id} normal + roughness + AO`) };

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    const groups = Math.ceil(size / 8);

    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: cfg } },
          { binding: 1, resource: { buffer: paramBuf } },
          { binding: 2, resource: { buffer: surface } },
          { binding: 3, resource: { buffer: rough } },
          ...(withAlpha ? [{ binding: 4, resource: { buffer: alpha } }] : []),
        ],
      }),
    );
    pass.dispatchWorkgroups(groups, groups);

    pass.setPipeline(this.finishPipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: this.finishPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: finBuf } },
          { binding: 1, resource: { buffer: surface } },
          { binding: 2, resource: { buffer: rough } },
          { binding: 3, resource: out.a.createView() },
          { binding: 4, resource: out.b.createView() },
          { binding: 5, resource: { buffer: alpha } },
        ],
      }),
    );
    pass.dispatchWorkgroups(groups, groups);
    pass.end();
    device.queue.submit([encoder.finish()]);

    // freed once the submitted work is done
    for (const b of [cfg, paramBuf, surface, rough, alpha, finBuf]) b.destroy();
    return out;
  }

  makeTexture(size, label) {
    return this.device.createTexture({
      label: `texture lab: ${label}`,
      size: [size, size],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
  }

  /**
   * Copy both textures back to the CPU.
   * @param {GeneratedTexture} tex
   * @returns {Promise<{ a: Uint8Array, b: Uint8Array }>}  size * size * 4 bytes each, rows top to bottom
   */
  async read(tex) {
    const [a, b] = await Promise.all([this.readTexture(tex.a, tex.size), this.readTexture(tex.b, tex.size)]);
    return { a, b };
  }

  async readTexture(texture, size) {
    const { device } = this;
    const rowBytes = size * 4;
    const stride = Math.ceil(rowBytes / 256) * 256; // copies need rows aligned to 256 bytes
    const buffer = device.createBuffer({ label: 'texture lab readback', size: stride * size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [size, size]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const out = new Uint8Array(rowBytes * size);
    for (let y = 0; y < size; y++) out.set(mapped.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
    buffer.unmap();
    buffer.destroy();
    return out;
  }
}
