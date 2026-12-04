// Dock layout: tool windows in a grid that never overlaps.
//
// The layout is a list of COLUMNS side by side; each column is split into ROWS (cells). Every shown window
// belongs to one cell; several windows in one cell show as pills (tabs) to switch between them. Sizes are
// shares of the column / row (normalized, so the cells always fill the whole area): dragging the splitter
// between two columns / rows moves size from one to the other, and every window in them scales along.
// Closing a window deletes its cell when nothing else is in it (and its column when that empties); the space
// goes to the neighbors. Reopening: back into its old cell if that still exists, else a new row in its old
// column, else a new column where it was; into an empty layout = the whole area.
//
// Moving a window: drag its pill onto another cell. Drop on its pill bar or in the middle = join that cell (pills);
// near the top / bottom edge = a new row above / below it; near the left / right edge = a new column beside it
// (the nearest edge wins).
//
// The whole state is plain JSON (remembered by the engine, see apps/engine ToolContext.saveUiState):
//   { cols: [{ id, size, rows: [{ id, size, active }] }],
//     windows: { [windowId]: { visible, cell, col, colIndex, rowIndex } } }   (col / indexes: where it was last)

const EDGE = 0.25; // drop zones: outer quarter of a cell = split, middle = join

/**
 * @typedef {{ id: string, title: string, el: HTMLElement, cell: string, visible: boolean, col?: string }} DockWindowDef
 *   cell / visible = the defaults (cell ids of the default layout); col = the column it opens in when its cell
 *   is gone (e.g. a window hidden by default)
 * @typedef {{ cols: { id: string, size: number, rows: { id: string, size: number, active?: string }[] }[],
 *   windows: Record<string, { visible: boolean, cell: string, col?: string, colIndex?: number, rowIndex?: number }> }} DockState
 */

export class Dock {
  /**
   * @param {HTMLElement} root
   * @param {{ windows: DockWindowDef[], defaultLayout: DockState['cols'], state?: DockState | null, onChange?: (state: DockState) => void }} options
   */
  constructor(root, { windows, defaultLayout, state, onChange = () => {} }) {
    this.root = root;
    this.root.classList.add('dock');
    this.defs = windows;
    this.onChange = onChange;
    const valid = state && Array.isArray(state.cols) && state.windows;
    /** @type {DockState} */
    this.state = valid ? structuredClone(state) : { cols: structuredClone(defaultLayout), windows: {} };
    for (const w of windows) {
      w.el.classList.add('dock-window');
      this.state.windows[w.id] ??= { visible: w.visible, cell: w.cell, col: w.col };
    }
    this.fixCells();
    this.render();
  }

  /** Windows for the Window menu. */
  list() {
    return this.defs.map((w) => ({ id: w.id, title: w.title, visible: this.state.windows[w.id].visible }));
  }

  isVisible(id) {
    return !!this.state.windows[id]?.visible;
  }

  /** Show / hide a window (it comes back where it was). */
  toggle(id, visible = !this.isVisible(id)) {
    const w = this.state.windows[id];
    if (!w || w.visible === visible) return;
    if (visible) this.place(id);
    else this.remember(id);
    w.visible = visible;
    this.changed();
  }

  /** Before a window leaves its cell: remember its column and position there. */
  remember(id) {
    const w = this.state.windows[id];
    const col = this.findCol(w.cell);
    if (!col) return;
    w.col = col.id;
    w.colIndex = this.state.cols.indexOf(col);
    w.rowIndex = col.rows.findIndex((r) => r.id === w.cell);
  }

  /** Give a window that is being shown a cell: its old one, a new row in its old column, or a new column. */
  place(id) {
    const s = this.state;
    const w = s.windows[id];
    const row = this.findRow(w.cell);
    if (row) {
      row.active = id;
      return;
    }
    const fresh = { id: this.newId('r'), size: 1, active: id };
    const col = s.cols.find((c) => c.id === w.col);
    if (col) {
      fresh.size = 1 / Math.max(1, col.rows.length); // the same share as the other rows
      col.rows.splice(Math.min(w.rowIndex ?? col.rows.length, col.rows.length), 0, fresh);
    } else {
      const size = s.cols.length ? 1 / s.cols.length : 1; // empty layout: the whole area
      s.cols.splice(Math.min(w.colIndex ?? s.cols.length, s.cols.length), 0, { id: w.col ?? this.newId('c'), size, rows: [fresh] });
    }
    w.cell = fresh.id;
  }

  /** Bring a window to the front of its cell (and show it). */
  focus(id) {
    this.toggle(id, true);
  }

  // ------------------------------------------------------------ state helpers

  findRow(cellId) {
    for (const c of this.state.cols) for (const r of c.rows) if (r.id === cellId) return r;
    return /** @type {any} */ (null);
  }

  findCol(cellId) {
    return this.state.cols.find((c) => c.rows.some((r) => r.id === cellId));
  }

  newId(prefix) {
    return `${prefix}${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Keep the layout tidy: every shown window in an existing cell, no cell without a shown window, no empty column,
   * sizes as shares that add up to 1 (so the cells always fill the area).
   */
  fixCells() {
    const s = this.state;
    for (const [id, w] of Object.entries(s.windows)) {
      if (!this.defs.some((d) => d.id === id)) delete s.windows[id];
      else if (w.visible && !this.findRow(w.cell)) this.place(id);
    }
    const used = new Set(Object.values(s.windows).filter((w) => w.visible).map((w) => w.cell));
    for (const c of s.cols) c.rows = c.rows.filter((r) => used.has(r.id));
    s.cols = s.cols.filter((c) => c.rows.length);
    normalize(s.cols);
    for (const c of s.cols) normalize(c.rows);
  }

  changed() {
    this.fixCells();
    this.render();
    this.onChange(structuredClone(this.state));
  }

  /** Windows of a cell that are shown, in the order they were defined. */
  visibleIn(cellId) {
    return this.defs.filter((d) => this.state.windows[d.id].visible && this.state.windows[d.id].cell === cellId);
  }

  // ------------------------------------------------------------ DOM

  render() {
    // closed windows wait in a hidden box inside the dock (still in the tool's DOM, so lookups keep working)
    const parking = document.createElement('div');
    parking.hidden = true;
    for (const d of this.defs) if (!this.isVisible(d.id)) parking.append(d.el);
    const cols = this.state.cols.filter((c) => c.rows.some((r) => this.visibleIn(r.id).length));
    const out = [];
    cols.forEach((col, ci) => {
      if (ci > 0) out.push(this.splitter('col', cols[ci - 1], col));
      const colEl = document.createElement('div');
      colEl.className = 'dock-col';
      colEl.style.flex = `${col.size} 1 0`;
      const rows = col.rows.filter((r) => this.visibleIn(r.id).length);
      rows.forEach((row, ri) => {
        if (ri > 0) colEl.append(this.splitter('row', rows[ri - 1], row));
        colEl.append(this.cell(row));
      });
      out.push(colEl);
    });
    if (!cols.length) {
      const empty = document.createElement('div');
      empty.className = 'dock-empty';
      empty.textContent = 'No windows open: use the Window menu.';
      out.push(empty);
    }
    this.root.replaceChildren(...out, parking);
  }

  /** One cell: pills (or the title) + the windows' bodies, only the active one shown. */
  cell(row) {
    const wins = this.visibleIn(row.id);
    if (!wins.some((w) => w.id === row.active)) row.active = wins[0].id;
    const cell = document.createElement('div');
    cell.className = 'dock-cell';
    cell.style.flex = `${row.size} 1 0`;
    cell.dataset.cell = row.id;
    const head = document.createElement('div');
    head.className = 'dock-head';
    for (const w of wins) {
      const pill = document.createElement('button');
      pill.className = `dock-pill${w.id === row.active ? ' active' : ''}`;
      pill.textContent = w.title;
      pill.title = 'Click to show, drag to move to another place';
      pill.addEventListener('pointerdown', (e) => this.startDrag(e, w.id, () => {
        row.active = w.id;
        this.changed();
      }));
      head.append(pill);
    }
    const close = document.createElement('button');
    close.className = 'dock-close';
    close.textContent = '✕';
    close.title = 'Close this window (Window menu brings it back)';
    close.addEventListener('click', () => this.toggle(row.active, false));
    head.append(close);
    const body = document.createElement('div');
    body.className = 'dock-body';
    for (const w of wins) {
      w.el.hidden = w.id !== row.active;
      body.append(w.el);
    }
    cell.append(head, body);
    return cell;
  }

  /** Draggable line between two columns or two rows: moves size from one to the other. */
  splitter(kind, a, b) {
    const el = document.createElement('div');
    el.className = `dock-split dock-split-${kind}`;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const prev = /** @type {HTMLElement} */ (el.previousElementSibling);
      const next = /** @type {HTMLElement} */ (el.nextElementSibling);
      const horizontal = kind === 'col';
      const pa = horizontal ? prev.getBoundingClientRect().width : prev.getBoundingClientRect().height;
      const pb = horizontal ? next.getBoundingClientRect().width : next.getBoundingClientRect().height;
      const total = a.size + b.size;
      const start = horizontal ? e.clientX : e.clientY;
      const move = (ev) => {
        const d = (horizontal ? ev.clientX : ev.clientY) - start;
        const na = Math.max(60, Math.min(pa + pb - 60, pa + d)); // keep both at least 60 px
        a.size = (total * na) / (pa + pb);
        b.size = total - a.size;
        prev.style.flex = `${a.size} 1 0`;
        next.style.flex = `${b.size} 1 0`;
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        this.onChange(structuredClone(this.state));
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
    });
    return el;
  }

  // ------------------------------------------------------------ moving windows

  /** Pointer down on a pill: a click selects it, a drag moves the window. */
  startDrag(e, id, onClick) {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost = null;
    let overlay = null;
    let target = null;
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!ghost) {
        ghost = document.createElement('div');
        ghost.className = 'dock-ghost';
        ghost.textContent = this.defs.find((d) => d.id === id)?.title ?? id;
        overlay = document.createElement('div');
        overlay.className = 'dock-drop';
        document.body.append(ghost, overlay);
      }
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY + 8}px`;
      target = this.dropTarget(ev.clientX, ev.clientY);
      overlay.hidden = !target;
      if (target) Object.assign(overlay.style, { left: `${target.rect.left}px`, top: `${target.rect.top}px`, width: `${target.rect.width}px`, height: `${target.rect.height}px` });
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      ghost?.remove();
      overlay?.remove();
      if (!ghost) return onClick();
      if (target) this.drop(id, target.cell, target.zone);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  /** Which cell and zone is under the pointer, and the rectangle to highlight. */
  dropTarget(x, y) {
    for (const cell of this.root.querySelectorAll('.dock-cell')) {
      const r = cell.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const u = (x - r.left) / r.width;
      const v = (y - r.top) / r.height;
      // over the cell's pill bar: always join (like dropping onto a tab bar); else the NEAREST edge within the
      // outer quarter splits (checking left / right first sent drops near the top-left corner to a new column)
      const head = cell.querySelector('.dock-head')?.getBoundingClientRect();
      const onHead = head && y >= head.top && y <= head.bottom;
      const edges = /** @type {[string, number][]} */ ([['left', u], ['right', 1 - u], ['top', v], ['bottom', 1 - v]]);
      const [nearest, dist] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
      const zone = onHead || dist >= EDGE ? 'center' : nearest;
      const rect = {
        left: zone === 'right' ? r.left + r.width / 2 : r.left,
        top: zone === 'bottom' ? r.top + r.height / 2 : r.top,
        width: zone === 'left' || zone === 'right' ? r.width / 2 : r.width,
        height: zone === 'top' || zone === 'bottom' ? r.height / 2 : r.height,
      };
      return { cell: /** @type {HTMLElement} */ (cell).dataset.cell ?? '', zone, rect };
    }
    return null;
  }

  drop(id, cellId, zone) {
    const w = this.state.windows[id];
    const row = this.findRow(cellId);
    const col = this.findCol(cellId);
    if (!row || !col) return;
    if (zone === 'center') {
      w.cell = cellId;
      row.active = id;
    } else if (zone === 'top' || zone === 'bottom') {
      if (w.cell === cellId && this.visibleIn(cellId).length === 1) return; // splitting a cell from itself
      this.remember(id);
      const fresh = { id: this.newId('r'), size: row.size / 2, active: id };
      row.size /= 2;
      col.rows.splice(col.rows.indexOf(row) + (zone === 'bottom' ? 1 : 0), 0, fresh);
      w.cell = fresh.id;
    } else {
      if (w.cell === cellId && col.rows.length === 1 && this.visibleIn(cellId).length === 1) return;
      this.remember(id);
      const fresh = { id: this.newId('c'), size: col.size / 2, rows: [{ id: this.newId('r'), size: 1, active: id }] };
      col.size /= 2;
      this.state.cols.splice(this.state.cols.indexOf(col) + (zone === 'right' ? 1 : 0), 0, fresh);
      w.cell = fresh.rows[0].id;
    }
    this.changed();
  }
}

/** Sizes -> shares adding up to 1 (missing / broken sizes count as an equal share). */
function normalize(items) {
  for (const it of items) if (!(it.size > 0)) it.size = 1 / items.length;
  const sum = items.reduce((t, it) => t + it.size, 0);
  for (const it of items) it.size /= sum;
}
