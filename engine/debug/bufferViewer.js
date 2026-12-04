// Buffer Viewer window: every GPU buffer (engine/gpu/tracker.js), biggest first.

import { listResources } from '../gpu/tracker.js';
import { fmtBytes } from './textureViewer.js';
import './debug.css';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

export class BufferViewer {
  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'buffer-viewer';
    this.el.innerHTML = `<div class="tv-summary"></div>
      <table class="debug-table"><thead><tr><th>Label</th><th>Size</th><th>Usage</th></tr></thead><tbody></tbody></table>`;
    this.signature = '';
    this.timer = setInterval(() => this.el.offsetParent && this.refresh(), 500);
  }

  refresh() {
    const list = listResources().filter((e) => e.kind === 'buffer').sort((a, b) => b.bytes - a.bytes);
    const signature = list.map((e) => e.id).join(',');
    if (signature === this.signature) return;
    this.signature = signature;
    const total = list.reduce((s, e) => s + e.bytes, 0);
    /** @type {HTMLElement} */ (this.el.querySelector('.tv-summary')).textContent = `${list.length} buffers · ${fmtBytes(total)}`;
    /** @type {HTMLElement} */ (this.el.querySelector('tbody')).innerHTML = list
      .map((e) => `<tr title="${esc(e.owner)}"><td>${esc(e.label || '(no label)')}</td><td>${fmtBytes(e.bytes)}</td><td class="debug-usage">${esc(e.usage.replaceAll(' | ', ' '))}</td></tr>`)
      .join('');
  }
}
