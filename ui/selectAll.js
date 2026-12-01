// "Select all" checkbox at the top of an asset list (texture lab, model lab): checked = everything
// selected, unchecking unselects everything, a dash (indeterminate) = some selected.

import { h } from './dom.js';

/**
 * @param {(all: boolean) => void} onToggle  true = select everything, false = unselect everything
 */
export function selectAllRow(onToggle) {
  const box = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', onchange: () => onToggle(box.checked) }));
  const count = h('span', { class: 'dim' });
  const el = h('label', { class: 'select-all', title: 'Select or unselect every item in the list' }, box, h('span', null, 'Select all'), count);
  return {
    el,
    /** @param {number} selected @param {number} total */
    update(selected, total) {
      box.checked = total > 0 && selected === total;
      box.indeterminate = selected > 0 && selected < total;
      count.textContent = `${selected} / ${total}`;
    },
  };
}
