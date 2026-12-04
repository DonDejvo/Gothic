// The graphics settings as a form (one row per GRAPHICS_FIELDS entry, grouped): used by the engine's Settings page
// and by the game page's start screen (phones). Every change goes into `graphics` at once and calls onChange.

import { GRAPHICS_FIELDS, graphics, setGraphics } from './settings.js';
import './graphicsForm.css';

/**
 * Fill `box` with the fields (replaces its content; call again to show changed values, e.g. after a reset).
 * @param {HTMLElement} box
 * @param {() => void} onChange
 */
export function renderGraphicsForm(box, onChange) {
  box.classList.add('graphics-form');
  box.replaceChildren();
  let group = '';
  for (const f of GRAPHICS_FIELDS) {
    if (f.group !== group) {
      group = f.group;
      box.append(Object.assign(document.createElement('h3'), { textContent: group }));
    }
    const row = document.createElement('div');
    row.className = 'setting';
    const value = graphics[f.key];
    if (f.options) {
      // a fixed choice (texture quality, ...)
      row.innerHTML = `<label>${f.label}</label>
        <select>${f.options.map((o, i) => `<option value="${o}" ${o === value ? 'selected' : ''}>${f.labels?.[i] ?? `${o} ${f.unit}`}</option>`).join('')}</select>
        <span></span>
        <small>${f.hint}</small>`;
      const select = /** @type {HTMLSelectElement} */ (row.querySelector('select'));
      select.addEventListener('change', () => {
        setGraphics({ ...graphics, [f.key]: Number(select.value) });
        onChange();
      });
      box.append(row);
      continue;
    }
    row.innerHTML = `<label>${f.label}</label>
      <input type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${value}">
      <span class="setting-value"><input type="number" min="${f.min}" max="${f.max}" step="${f.step}" value="${value}"> ${f.unit}</span>
      <small>${f.hint}</small>`;
    const [range, number] = /** @type {HTMLInputElement[]} */ ([...row.querySelectorAll('input')]);
    const set = (v) => {
      setGraphics({ ...graphics, [f.key]: Number(v) });
      range.value = number.value = String(graphics[f.key]);
      onChange();
    };
    range.addEventListener('input', () => set(range.value));
    number.addEventListener('change', () => set(number.value));
    box.append(row);
  }
}
