// Keyboard/mouse + touch -> abstract actions: move (x = right, y = up, z = forward), look, fast.
//
// Desktop: WASD move, Space/E up, C/Q down, Shift fast, click to capture the mouse for looking.
// Touch:   left half of the screen = virtual stick (where the finger lands is the stick center),
//          right half = drag to look.

const MOUSE_SENSITIVITY = 0.0025; // radians per pixel
const TOUCH_SENSITIVITY = 0.006;
const STICK_RADIUS = 60; // CSS pixels

export class Input {
  /** @param {HTMLElement} element  the canvas */
  constructor(element) {
    this.element = element;
    /** false = ignore keys (e.g. the game is stopped and the editor has the keyboard) */
    this.enabled = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.keys = new Set();
    /** keys pressed since the last wasPressed() check (a tap shorter than a frame still counts) */
    this.pressed = new Set();
    this.lookX = 0;
    this.lookY = 0;
    this.stick = { id: -1, ox: 0, oy: 0, x: 0, y: 0 };
    this.lookTouch = { id: -1, x: 0, y: 0 };
    this.move = { x: 0, y: 0, z: 0 };
    this.fast = false;

    this.stickBase = makeCircle(STICK_RADIUS * 2, 'rgba(255,255,255,0.15)');
    this.stickKnob = makeCircle(STICK_RADIUS, 'rgba(255,255,255,0.35)');

    addEventListener('keydown', (e) => {
      if (!this.enabled || /** @type {HTMLElement} */ (e.target).closest?.('input, select, textarea')) return;
      this.keys.add(e.code);
      if (!e.repeat) this.pressed.add(e.code);
    }, { signal });
    addEventListener('keyup', (e) => this.keys.delete(e.code), { signal });
    addEventListener('blur', () => this.keys.clear(), { signal });

    element.addEventListener('click', () => {
      if (document.pointerLockElement !== element) element.requestPointerLock?.();
    }, { signal });
    addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== element) return;
      this.lookX += e.movementX * MOUSE_SENSITIVITY;
      this.lookY += e.movementY * MOUSE_SENSITIVITY;
    }, { signal });

    const opts = { passive: false, signal };
    element.addEventListener('touchstart', (e) => this.onTouchStart(e), opts);
    element.addEventListener('touchmove', (e) => this.onTouchMove(e), opts);
    element.addEventListener('touchend', (e) => this.onTouchEnd(e), opts);
    element.addEventListener('touchcancel', (e) => this.onTouchEnd(e), opts);
  }

  /** Forget held keys and pending look / presses (when the game starts or stops). */
  reset() {
    this.keys.clear();
    this.pressed.clear();
    this.lookX = this.lookY = 0;
  }

  /** Remove the event listeners and the touch stick. */
  dispose() {
    this.abort.abort();
    this.stickBase.remove();
    this.stickKnob.remove();
  }

  /** Call once per frame before reading `move`. */
  poll() {
    const k = (code) => (this.keys.has(code) ? 1 : 0);
    let x = k('KeyD') - k('KeyA');
    let z = k('KeyW') - k('KeyS');
    const y = k('Space') + k('KeyE') - k('KeyC') - k('KeyQ');
    if (this.stick.id >= 0) {
      x += this.stick.x;
      z -= this.stick.y; // finger up = forward
    }
    this.move.x = clamp1(x);
    this.move.y = clamp1(y);
    this.move.z = clamp1(z);
    this.fast = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
  }

  /** Was this key pressed since the last time it was asked? (jump: one press = one jump) */
  wasPressed(code) {
    const p = this.pressed.has(code);
    this.pressed.delete(code);
    return p;
  }

  /** Look delta since the last call, in radians. */
  consumeLook() {
    const out = { x: this.lookX, y: this.lookY };
    this.lookX = 0;
    this.lookY = 0;
    return out;
  }

  /** @param {TouchEvent} e */
  onTouchStart(e) {
    e.preventDefault();
    const half = this.element.clientWidth / 2;
    for (const t of e.changedTouches) {
      if (t.clientX < half && this.stick.id < 0) {
        Object.assign(this.stick, { id: t.identifier, ox: t.clientX, oy: t.clientY, x: 0, y: 0 });
        place(this.stickBase, t.clientX, t.clientY);
        place(this.stickKnob, t.clientX, t.clientY);
      } else if (this.lookTouch.id < 0) {
        Object.assign(this.lookTouch, { id: t.identifier, x: t.clientX, y: t.clientY });
      }
    }
  }

  /** @param {TouchEvent} e */
  onTouchMove(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this.stick.id) {
        let dx = (t.clientX - this.stick.ox) / STICK_RADIUS;
        let dy = (t.clientY - this.stick.oy) / STICK_RADIUS;
        const len = Math.hypot(dx, dy);
        if (len > 1) {
          dx /= len;
          dy /= len;
        }
        this.stick.x = dx;
        this.stick.y = dy;
        place(this.stickKnob, this.stick.ox + dx * STICK_RADIUS, this.stick.oy + dy * STICK_RADIUS);
      } else if (t.identifier === this.lookTouch.id) {
        this.lookX += (t.clientX - this.lookTouch.x) * TOUCH_SENSITIVITY;
        this.lookY += (t.clientY - this.lookTouch.y) * TOUCH_SENSITIVITY;
        this.lookTouch.x = t.clientX;
        this.lookTouch.y = t.clientY;
      }
    }
  }

  /** @param {TouchEvent} e */
  onTouchEnd(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this.stick.id) {
        this.stick.id = -1;
        this.stickBase.hidden = true;
        this.stickKnob.hidden = true;
      } else if (t.identifier === this.lookTouch.id) {
        this.lookTouch.id = -1;
      }
    }
  }
}

const clamp1 = (v) => Math.max(-1, Math.min(1, v));

function makeCircle(size, color) {
  const el = document.createElement('div');
  Object.assign(el.style, {
    position: 'fixed',
    width: `${size}px`,
    height: `${size}px`,
    marginLeft: `${-size / 2}px`,
    marginTop: `${-size / 2}px`,
    borderRadius: '50%',
    background: color,
    pointerEvents: 'none',
    zIndex: '10',
  });
  el.hidden = true;
  document.body.append(el);
  return el;
}

function place(el, x, y) {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.hidden = false;
}
