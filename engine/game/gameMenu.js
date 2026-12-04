// In-game "Game Settings" window (F2, fullscreen over the game): time of day, walk / fly, fly speed, fullscreen.
// Edits engine/game/settings.js gameSettings directly (memory only).

import { gameSettings } from './settings.js';

export class GameMenu {
  /** @param {HTMLElement} parent */
  constructor(parent) {
    this.open = false;
    this.lastRefresh = 0;
    this.el = document.createElement('div');
    this.el.className = 'game-window game-menu';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="game-window-title">Game Settings <button class="game-close" title="Close (F2)">✕</button></div>
      <div class="game-menu-body">
      <h4>Time of day</h4>
      <label>Time <b data-v="time"></b>
        <input type="range" min="0" max="24" step="0.25" data-k="timeOfDay"></label>
      <label>Speed
        <select data-k="timeSpeed">
          <option value="0">Paused</option>
          <option value="1">1x (24 min per day)</option>
          <option value="10">10x</option>
          <option value="60">60x (1 game hour per second)</option>
        </select></label>
      <h4>Movement</h4>
      <label>Mode <small>F switches</small>
        <select data-k="mode">
          <option value="walk">Walk (collisions, gravity)</option>
          <option value="fly">Fly (no collisions)</option>
        </select></label>
      <label>Fly speed <b data-v="flySpeed"></b>
        <input type="range" min="5" max="300" step="5" data-k="flySpeed"></label>
      <h4>Display</h4>
      <label class="game-check"><input type="checkbox" data-fullscreen> Fullscreen <small data-v="fullscreen"></small></label>
      </div>`;
    parent.append(this.el);
    // fullscreen: the game alone (its own element, with the buttons and windows over it), not the whole page
    const fs = /** @type {HTMLInputElement} */ (this.el.querySelector('[data-fullscreen]'));
    if (!document.fullscreenEnabled) {
      fs.disabled = true;
      /** @type {HTMLElement} */ (this.el.querySelector('[data-v="fullscreen"]')).textContent = 'not supported by this browser';
    }
    fs.addEventListener('change', () => {
      if (fs.checked) parent.requestFullscreen?.().catch(() => (fs.checked = false));
      else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    });
    // also when fullscreen ends some other way (Esc, the phone's back gesture)
    document.addEventListener('fullscreenchange', () => (fs.checked = !!document.fullscreenElement));
    this.el.querySelector('.game-close')?.addEventListener('click', () => this.toggle());
    for (const input of this.el.querySelectorAll('[data-k]')) {
      const el = /** @type {HTMLInputElement} */ (input);
      const key = el.dataset.k ?? '';
      el.addEventListener('input', () => {
        /** @type {any} */ (gameSettings)[key] = key === 'mode' ? el.value : Number(el.value);
        this.refresh(0, true);
      });
    }
  }

  toggle() {
    this.open = !this.open;
    this.el.hidden = !this.open;
    if (this.open) this.refresh(0, true);
  }

  /** Show the current values (the clock moves on its own): a few times per second, never under the pointer. */
  refresh(time, now = false) {
    if (!this.open || (!now && time - this.lastRefresh < 0.5)) return;
    this.lastRefresh = time;
    for (const input of this.el.querySelectorAll('[data-k]')) {
      const el = /** @type {HTMLInputElement} */ (input);
      if (el.matches(':active')) continue; // being dragged
      el.value = String(/** @type {any} */ (gameSettings)[el.dataset.k ?? '']);
    }
    const h = gameSettings.timeOfDay;
    /** @type {HTMLElement} */ (this.el.querySelector('[data-v="time"]')).textContent =
      `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
    /** @type {HTMLElement} */ (this.el.querySelector('[data-v="flySpeed"]')).textContent = `${gameSettings.flySpeed} m/s`;
  }
}
