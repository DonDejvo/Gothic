// Settings page (a tab like the tools): engine-wide settings, one section per kind. Graphics: the same for every
// project, remembered by the engine; a running game uses changes at once.

import { GRAPHICS_DEFAULTS, saveGraphics, setGraphics } from '@engine/game/settings.js';
import { renderGraphicsForm } from '@engine/game/graphicsForm.js';

/** @param {HTMLElement} root */
export async function mount(root) {
  root.classList.add('settings-page');
  root.innerHTML = `
    <div class="settings-body">
      <section class="settings-section">
        <div class="settings-head"><h2>Graphics</h2><button class="settings-reset">Reset to Defaults</button></div>
        <div class="settings-fields"></div>
      </section>
    </div>`;
  const box = /** @type {HTMLElement} */ (root.querySelector('.settings-fields'));

  const render = () => renderGraphicsForm(box, saveGraphics);
  root.querySelector('.settings-reset')?.addEventListener('click', () => {
    setGraphics(GRAPHICS_DEFAULTS);
    saveGraphics();
    render();
  });
  render();
  return { save: async () => {}, isModified: () => false, show: render };
}
