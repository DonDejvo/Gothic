// Texture Viewer window: every GPU texture on the left (engine/gpu/tracker.js), the opened ones on the right.
// Click a texture to open it; several can be open at once, side by side in a row that scrolls sideways (the
// newest on the right), each with its own mip / layer / channel / range.
// How a texture is shown is detected from what it holds (texturePreview.js detectView): depth / Hi-Z = log
// scale, data = range fitted to the values (and kept fitted while shown), colors = 0..1.

import { listResources } from '../gpu/tracker.js';
import { detectView, TexturePreview } from './texturePreview.js';
import './debug.css';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
export const fmtBytes = (b) => (b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`);

export class TextureViewer {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    this.el = document.createElement('div');
    this.el.className = 'texture-viewer';
    this.el.innerHTML = `
      <div class="tv-list"><div class="tv-summary"></div><table class="debug-table"><tbody></tbody></table></div>
      <div class="tv-open"><div class="tv-empty">Click a texture on the left to open it.</div></div>`;
    this.listBody = /** @type {HTMLElement} */ (this.el.querySelector('tbody'));
    this.openBox = /** @type {HTMLElement} */ (this.el.querySelector('.tv-open'));
    /** @type {Map<number, TextureCard>} */
    this.cards = new Map();
    this.signature = '';
    // refresh while shown: the list when textures come and go, the open pictures (render targets change)
    this.timer = setInterval(() => {
      if (!this.el.offsetParent) return;
      this.refreshList();
      for (const c of this.cards.values()) c.update();
    }, 250);
  }

  refreshList() {
    const list = listResources().filter((e) => e.kind === 'texture').sort((a, b) => b.bytes - a.bytes);
    const signature = list.map((e) => e.id).join(',');
    if (signature === this.signature) return;
    this.signature = signature;
    const total = list.reduce((s, e) => s + e.bytes, 0);
    /** @type {HTMLElement} */ (this.el.querySelector('.tv-summary')).textContent = `${list.length} textures · ${fmtBytes(total)}`;
    this.listBody.innerHTML = list
      .map(
        (e) => `<tr data-id="${e.id}" class="${this.cards.has(e.id) ? 'selected' : ''}" title="${esc(e.format)} · ${e.mips} mip(s) · ${esc(e.usage)} · ${esc(e.owner)}">
          <td>${esc(e.label || '(no label)')}</td><td>${e.size?.[0]}×${e.size?.[1]}${(e.size?.[2] ?? 1) > 1 ? `×${e.size?.[2]}` : ''}</td><td>${fmtBytes(e.bytes)}</td></tr>`,
      )
      .join('');
    const byId = new Map(list.map((e) => [e.id, e]));
    for (const row of this.listBody.querySelectorAll('tr')) {
      row.addEventListener('click', () => {
        const e = byId.get(Number(/** @type {HTMLElement} */ (row).dataset.id));
        if (e) this.open(e);
      });
    }
    // cards of destroyed textures close by themselves
    for (const [id, card] of this.cards) if (!byId.has(id)) this.close(id);
  }

  /** @param {import('../gpu/tracker.js').TrackedResource} e */
  open(e) {
    if (this.cards.has(e.id)) return this.cards.get(e.id)?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const card = new TextureCard(this.device, e, () => this.close(e.id));
    this.cards.set(e.id, card);
    this.openBox.querySelector('.tv-empty')?.remove();
    this.openBox.append(card.el);
    card.el.scrollIntoView({ block: 'nearest', inline: 'end' });
    this.listBody.querySelector(`tr[data-id="${e.id}"]`)?.classList.add('selected');
    card.update();
  }

  close(id) {
    this.cards.get(id)?.destroy();
    this.cards.delete(id);
    this.listBody.querySelector(`tr[data-id="${id}"]`)?.classList.remove('selected');
  }
}

/** One opened texture: picture + its own view settings. */
class TextureCard {
  constructor(device, entry, onClose) {
    this.ref = /** @type {{ deref: () => GPUTexture | undefined }} */ (entry.ref);
    const d = detectView(entry);
    this.kind = d.kind;
    this.view = { mip: 0, layer: 0, lo: 0, hi: 1, channel: d.channel, logScale: d.logScale };
    this.auto = d.measure; // range follows the values
    this.el = document.createElement('div');
    this.el.className = 'tv-card';
    this.el.innerHTML = `
      <div class="tv-card-head"><b>${esc(entry.label || '(no label)')}</b><span class="tv-meta"></span><button class="tv-close" title="Close">✕</button></div>
      <canvas></canvas>
      <div class="tv-msg"></div>
      <div class="tv-controls">
        <label>Mip <input type="number" min="0" step="1" data-p="mip"></label>
        <label>Layer <input type="number" min="0" step="1" data-p="layer"></label>
        <select data-p="channel"><option value="0">RGB</option><option value="1">R</option><option value="2">G</option><option value="3">B</option><option value="4">A</option></select>
        <select data-p="logScale"><option value="0">Linear</option><option value="1">Log</option></select>
        <input type="number" step="any" data-p="lo" title="black"> – <input type="number" step="any" data-p="hi" title="white">
        <button class="tv-auto" title="Fit the range to the values (and keep it fitted)">Auto</button>
      </div>`;
    this.preview = new TexturePreview(device, /** @type {HTMLCanvasElement} */ (this.el.querySelector('canvas')), 260);
    this.el.querySelector('.tv-close')?.addEventListener('click', onClose);
    this.el.querySelector('.tv-auto')?.addEventListener('click', () => {
      this.auto = true;
      this.update();
    });
    for (const input of this.el.querySelectorAll('[data-p]')) {
      const el = /** @type {HTMLInputElement} */ (input);
      el.addEventListener('input', () => {
        const key = el.dataset.p ?? '';
        /** @type {any} */ (this.view)[key] = key === 'logScale' ? el.value === '1' : Number(el.value);
        if (key === 'lo' || key === 'hi') this.auto = false; // set by hand
        this.update();
      });
    }
    this.sync();
  }

  sync() {
    for (const input of this.el.querySelectorAll('[data-p]')) {
      const el = /** @type {HTMLInputElement} */ (input);
      if (document.activeElement === el) continue; // being edited
      const v = /** @type {any} */ (this.view)[el.dataset.p ?? ''];
      el.value = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
    }
  }

  async update() {
    const tex = this.ref.deref();
    if (!tex) return;
    const v = this.view;
    v.mip = Math.min(Math.max(0, Math.floor(v.mip)), tex.mipLevelCount - 1);
    v.layer = Math.min(Math.max(0, Math.floor(v.layer)), tex.depthOrArrayLayers - 1);
    if (this.auto) {
      const m = await this.preview.measure(tex, v.mip, v.layer);
      if (m) {
        const shown = v.channel === 0 ? [0, 1, 2].filter((c) => c < m.channels) : [Math.min(v.channel - 1, m.channels - 1)];
        const lo = Math.min(...shown.map((c) => (v.logScale ? m.minPositive[c] : m.min[c])));
        let hi = Math.max(...shown.map((c) => m.max[c]));
        if (hi >= lo) {
          if (hi === lo) hi = lo + 1e-6;
          v.lo = Number(lo.toPrecision(4));
          v.hi = Number(hi.toPrecision(4)) > v.lo ? Number(hi.toPrecision(4)) : hi;
        }
      }
    }
    this.sync();
    const w = Math.max(1, tex.width >> v.mip);
    const h = Math.max(1, tex.height >> v.mip);
    /** @type {HTMLElement} */ (this.el.querySelector('.tv-meta')).textContent = `${this.kind} · ${tex.format} · ${w}×${h}${tex.depthOrArrayLayers > 1 ? ` · ${tex.depthOrArrayLayers} layers` : ''}`;
    const problem = this.preview.show(tex, v);
    /** @type {HTMLElement} */ (this.el.querySelector('canvas')).hidden = !!problem;
    /** @type {HTMLElement} */ (this.el.querySelector('.tv-msg')).textContent = problem;
  }

  destroy() {
    this.preview.destroy();
    this.el.remove();
  }
}
