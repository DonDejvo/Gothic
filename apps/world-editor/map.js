// Top-down map: draws the terrain shading and every object of world.json, and handles editing with
// the mouse. Coordinates: world x to the right, world z down (north at the top), 1 unit = 1 m.
//
// Mouse: the LEFT button does what the active tool does, the RIGHT (or middle) button always pans,
// the wheel zooms.
//   Tools:  Q select (click / drag a rectangle; Shift adds, Ctrl removes)
//           W move, E rotate, R scale: drag anywhere to transform the selection
//           (pressing on something unselected selects it first). X / Z lock an axis while dragging,
//           Ctrl snaps, Esc cancels.
//           D pivot: click / drag places the center for rotate and scale (C: back to the middle).
//   T (edge mode): insert a point on the selected edge (the one nearest the mouse): it slides along the edge with
//      the mouse (orange), a click or Enter keeps it, Esc cancels. Areas / paths / rivers get a new point, caves
//      a new chamber splitting the tunnel. (No double-clicking anywhere: a new shape is finished with Enter.)
//   T (vertex mode, a cave chamber selected): a new chamber branching off it: an orange point (+ orange dashed tunnel
//      to the chamber) starts on the chamber and follows the mouse; a click or Enter adds chamber + tunnel, Esc cancels.
//   Selection modes: 1 objects, 2 edges, 3 vertices.

import { evalHeightModel, fitHeightModel } from '@gen/terrain/heightModel.js';
import { meanValueCoordinates, pointInPolygon, polygonArea } from '@engine/math/polygon.js';
import { beginDrag, edit, emit, hooks, listOf, partArray, redo, select, selected, setTool, store, undo, uniqueId } from './store.js';
import {
  allObjects, edgesInRect, edgesOf, getPoint, modeSet, nearestEdge, nearestPoint, objectKey, parseKey, partTypeOf, pivot,
  pointKey, pointsInRect, pointsOf, pruneSelection, setPoint, transformKeys, CHILD_LISTS, isChildPointKey, outlineOf,
  pointsNear, edgesNear, withDescendants, editableIds,
} from './geometry.js';
import { alignToParents, terrainAt } from './parentHeight.js';

const WORLD = 2048;
const HANDLE = 7; // px
const ARROW = { start: 16, end: 70 }; // move / scale tool axis arrows: px from the pivot
const HEIGHT_PER_PX = 0.1; // the move tool's Y arrow: meters of height per screen pixel dragged
const ACCENT = '#f0b54a';
const SELECTED = '#ffcf6a';
const INSERT = '#ff8a2a'; // the point being inserted on an edge (T)
const TOOL_KEYS = { q: 'select', w: 'move', e: 'rotate', r: 'scale', d: 'pivot' };
const CURSORS = { select: 'crosshair', move: 'move', rotate: 'grab', scale: 'nwse-resize', pivot: 'cell' };

hooks.prune = pruneSelection;
// "y follows parent" (parentHeight.js), with the exact terrain height (groundAt rounds to 0.5 m)
hooks.settle = () => alignToParents(terrainAt, { keepEdits: true });

export class MapView {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, { onStatus }) {
    this.canvas = canvas;
    this.ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    this.onStatus = onStatus;
    this.view = { cx: WORLD / 2, cz: WORLD / 2, scale: 0.35 }; // scale = screen px per meter
    /** @type {HTMLCanvasElement | null} */
    this.shade = null;
    this.showTerrain = true;
    this.showAreas = true;
    this.mouse = { x: 0, z: 0, sx: 0, sy: 0 };
    this.ctrl = false;
    this.drag = null;
    /** running move/rotate/scale drag, see startTransform */
    this.xform = null;
    this.pending = false;
    this.fitted = false;

    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('keydown', (e) => this.onKey(e));
    store.listeners.add(() => this.requestDraw());
    this.setTool(store.xtool);
  }

  // ------------------------------------------------------------ view

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * devicePixelRatio));
    this.canvas.height = Math.max(1, Math.round(r.height * devicePixelRatio));
    if (!this.fitted && r.width > 0) {
      this.view.scale = (Math.min(r.width, r.height) * devicePixelRatio * 0.95) / WORLD;
      this.fitted = true;
    }
    this.requestDraw();
  }

  toScreen(x, z) {
    return [(x - this.view.cx) * this.view.scale + this.canvas.width / 2, (z - this.view.cz) * this.view.scale + this.canvas.height / 2];
  }

  toWorld(sx, sy) {
    return [(sx - this.canvas.width / 2) / this.view.scale + this.view.cx, (sy - this.canvas.height / 2) / this.view.scale + this.view.cz];
  }

  /** Visible world rectangle [x0, z0, x1, z1]. */
  viewRect() {
    const [x0, z0] = this.toWorld(0, 0);
    const [x1, z1] = this.toWorld(this.canvas.width, this.canvas.height);
    return [x0, z0, x1, z1];
  }

  eventPos(e) {
    const r = this.canvas.getBoundingClientRect();
    const sx = (e.clientX - r.left) * devicePixelRatio;
    const sy = (e.clientY - r.top) * devicePixelRatio;
    const [x, z] = this.toWorld(sx, sy);
    return { sx, sy, x, z };
  }

  /** px -> meters at the current zoom */
  px(n) {
    return (n * devicePixelRatio) / this.view.scale;
  }

  /** @param {HTMLCanvasElement | null} shade */
  setShade(shade) {
    this.shade = shade;
    this.requestDraw();
  }

  requestDraw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.draw();
    });
  }

  // ------------------------------------------------------------ drawing

  /** Water: lakes = blue over the area + height label; rivers = blue centre line + flow arrows. */
  drawWater() {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    for (const a of listOf('area')) {
      if (!a.water) continue;
      this.curve(a.polygon, true);
      ctx.fillStyle = 'rgba(40, 110, 200, 0.35)';
      ctx.fill();
      const cx = a.polygon.reduce((s, p) => s + p[0], 0) / a.polygon.length;
      const cz = a.polygon.reduce((s, p) => s + p[1], 0) / a.polygon.length;
      const [sx, sy] = this.toScreen(cx, cz);
      this.label(`water ${a.water.height} m`, sx, sy);
    }
    for (const l of listOf('line')) {
      if (!l.water) continue;
      const pts = l.water.reverse ? [...l.points].reverse() : l.points; // control points; arrows along the curve below
      this.path(outlineOf(pts, false), false);
      ctx.lineWidth = Math.max(1.5 * dpr, l.width * 0.4 * this.view.scale);
      ctx.strokeStyle = 'rgba(70, 150, 240, 0.9)';
      ctx.stroke();
      // an arrow every ~80 px along the flow
      const spacing = (80 * dpr) / this.view.scale;
      let carry = spacing / 2;
      const curve = outlineOf(pts, false);
      for (let k = 0; k + 1 < curve.length; k++) {
        const [ax, az] = curve[k];
        const [bx, bz] = curve[k + 1];
        const len = Math.hypot(bx - ax, bz - az);
        for (let d = carry; d < len; d += spacing) {
          const [sx, sy] = this.toScreen(ax + ((bx - ax) * d) / len, az + ((bz - az) * d) / len);
          const [ex, ey] = this.toScreen(bx, bz);
          const ang = Math.atan2(ey - sy, ex - sx);
          const r = 6 * dpr;
          ctx.beginPath();
          ctx.moveTo(sx + Math.cos(ang) * r, sy + Math.sin(ang) * r);
          ctx.lineTo(sx + Math.cos(ang + 2.5) * r, sy + Math.sin(ang + 2.5) * r);
          ctx.lineTo(sx + Math.cos(ang - 2.5) * r, sy + Math.sin(ang - 2.5) * r);
          ctx.closePath();
          ctx.fillStyle = '#d8ecff';
          ctx.fill();
        }
        carry = (((carry - len) % spacing) + spacing) % spacing;
      }
    }
  }

  draw() {
    const { ctx, canvas } = this;
    const dpr = devicePixelRatio;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#111111';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!store.world) return;

    const [x0, y0] = this.toScreen(0, 0);
    const [x1, y1] = this.toScreen(WORLD, WORLD);
    ctx.fillStyle = '#242424';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    if (this.shade && this.showTerrain) {
      ctx.imageSmoothingEnabled = this.view.scale < 2;
      ctx.drawImage(this.shade, x0, y0, x1 - x0, y1 - y0);
    }

    const typeColor = new Map(store.types.types.map((t) => [t.id, t.color]));
    ctx.lineCap = ctx.lineJoin = 'round';

    for (const a of listOf('area')) {
      const color = typeColor.get(a.type) ?? '#ff00ff';
      this.curve(a.polygon, true);
      if (this.showAreas) {
        ctx.globalAlpha = this.showTerrain && this.shade ? 0.3 : 0.75;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    for (const l of listOf('line')) {
      this.curve(l.points, false);
      ctx.lineWidth = Math.max(2 * dpr, l.width * this.view.scale);
      ctx.strokeStyle = typeColor.get(l.type) ?? '#ff00ff';
      ctx.stroke();
    }
    this.drawWater();

    for (const c of listOf('cave')) {
      const nodes = new Map(c.nodes.map((n) => [n.id, n]));
      for (const t of c.tunnels ?? []) {
        const a = nodes.get(t.from);
        const b = nodes.get(t.to);
        if (!a || !b) continue;
        this.tunnelShape([a.p, ...(t.via ?? []), b.p], a.r, b.r);
      }
      for (const n of c.nodes) {
        const [sx, sy] = this.toScreen(n.p[0], n.p[2]);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(4 * dpr, n.r * this.view.scale), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(220, 220, 220, 0.2)';
        ctx.fill();
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = '#d8d8d8';
        // a chamber above the ground is not built (its tunnel becomes an entrance): dashed outline
        const outside = Number.isFinite(this.groundAt(n.p[0], n.p[2])) && n.p[1] > this.groundAt(n.p[0], n.p[2]);
        if (outside) ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (this.view.scale * n.r > 6 * dpr || store.selection?.id === c.id || (store.selMode === 'vertex' && editableIds().has(c.id))) this.label(`${n.id} y${n.p[1]}${outside ? ' (outside)' : ''}`, sx, sy - Math.max(6 * dpr, n.r * this.view.scale) - 4 * dpr);
      }
    }

    for (const a of listOf('area')) for (const [x, z] of a.heights) this.dot(x, z, 2.5 * dpr, 'rgba(255,255,255,0.6)');

    // static lights: a dot in their color with rays; the range circle for the active one
    for (const l of listOf('light')) {
      const [sx, sy] = this.toScreen(l.p[0], l.p[2]);
      if (store.selection?.kind === 'light' && store.selection.id === l.id) {
        ctx.setLineDash([4 * dpr, 4 * dpr]);
        ctx.lineWidth = 1 * dpr;
        ctx.strokeStyle = l.color;
        this.ring(l.p[0], l.p[2], l.range * this.view.scale);
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        ctx.moveTo(sx + Math.cos(a) * 6 * dpr, sy + Math.sin(a) * 6 * dpr);
        ctx.lineTo(sx + Math.cos(a) * 10 * dpr, sy + Math.sin(a) * 10 * dpr);
      }
      ctx.stroke();
      this.dot(l.p[0], l.p[2], 4.5 * dpr, l.color, '#000');
    }

    // empties: a small cross in a circle (only a position, for grouping children)
    for (const em of listOf('empty')) {
      const [sx, sy] = this.toScreen(em.p[0], em.p[2]);
      ctx.strokeStyle = '#e8e8e8';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(sx - 8 * dpr, sy);
      ctx.lineTo(sx + 8 * dpr, sy);
      ctx.moveTo(sx, sy - 8 * dpr);
      ctx.lineTo(sx, sy + 8 * dpr);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, 4 * dpr, 0, Math.PI * 2);
      ctx.stroke();
    }

    // placed models: their footprint (model bounds, turned by yaw, scaled), a tick on the front side (+z of the model,
    // where a building's doorway is), the name when zoomed in
    for (const m of listOf('model')) {
      const corners = modelFootprint(m);
      ctx.fillStyle = 'rgba(150, 110, 70, 0.45)';
      ctx.strokeStyle = '#d8b890';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      corners.forEach(([x, z], i) => {
        const [sx, sy] = this.toScreen(x, z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const [cx, cy] = this.toScreen(m.p[0], m.p[2]);
      const [fx, fz] = modelFront(m);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + fx * 12 * dpr, cy + fz * 12 * dpr);
      ctx.stroke();
      this.dot(m.p[0], m.p[2], 3 * dpr, '#d8b890', '#000');
      if (this.view.scale > 1.5) {
        ctx.fillStyle = '#e8d8c0';
        ctx.font = `${11 * dpr}px sans-serif`;
        ctx.fillText(m.model, cx + 6 * dpr, cy - 6 * dpr);
      }
    }

    // player start: a circle with an arrow in the facing direction (yaw 0 = north = -z, 90 = east)
    for (const pl of listOf('player')) {
      const [sx, sy] = this.toScreen(pl.p[0], pl.p[2]);
      const a = ((pl.yaw ?? 0) * Math.PI) / 180;
      const fx = Math.sin(a);
      const fy = -Math.cos(a);
      ctx.fillStyle = '#3fbf5f';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(sx, sy, 6 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx + fx * 16 * dpr, sy + fy * 16 * dpr);
      ctx.lineTo(sx + (fx * 7 - fy * 5) * dpr, sy + (fy * 7 + fx * 5) * dpr);
      ctx.lineTo(sx + (fx * 7 + fy * 5) * dpr, sy + (fy * 7 - fx * 5) * dpr);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    this.drawActive();
    this.drawSelection();
    this.drawPivot();
    this.drawInsert();
    this.drawBranch();
    this.drawTool();
    this.drawMarquee();
    this.drawInfo();
  }

  /** The active object (shown in the properties panel): blend band + height labels. */
  drawActive() {
    const { ctx } = this;
    const sel = store.selection;
    const obj = selected();
    if (!sel || !obj) return;
    if (sel.kind === 'area') {
      const band = obj.edge;
      if (band > 0) {
        this.curve(obj.polygon, true);
        ctx.lineWidth = band * this.view.scale;
        ctx.strokeStyle = 'rgba(240, 181, 74, 0.18)';
        ctx.stroke();
      }
      if (sel.kind === 'area') {
        obj.heights.forEach(([x, z, h], i) => {
          const active = sel.part?.type === 'height' && sel.part.index === i;
          this.dot(x, z, (active ? 6 : 4.5) * devicePixelRatio, active ? ACCENT : '#fff', '#000');
          const [sx, sy] = this.toScreen(x, z);
          this.label(`${h} m`, sx, sy - 9 * devicePixelRatio);
        });
      }
    } else if (sel.kind === 'line') {
      this.curve(obj.points, false);
      ctx.lineWidth = (obj.width + obj.edge * 2) * this.view.scale;
      ctx.strokeStyle = 'rgba(240, 181, 74, 0.18)';
      ctx.stroke();
    }
  }

  drawSelection() {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const mode = store.selMode;

    if (mode === 'object') {
      // a selected collection shows its members as selected
      const shown = new Set();
      for (const { kind, o } of allObjects()) {
        if (!store.selObjects.has(objectKey(kind, o.id))) continue;
        if (kind === 'collection') for (const id of withDescendants(o.id)) shown.add(id);
        else shown.add(o.id);
      }
      for (const { kind, o } of allObjects()) {
        if (!shown.has(o.id)) continue;
        ctx.strokeStyle = SELECTED;
        ctx.lineWidth = 2.5 * dpr;
        if (kind === 'area') {
          this.curve(o.polygon, true);
          ctx.stroke();
        } else if (kind === 'line') {
          this.curve(o.points, false);
          ctx.stroke();
        } else if (kind === 'cave') {
          for (const e of edgesOf(kind, o)) this.segment(e.ax, e.az, e.bx, e.bz);
          for (const n of o.nodes) this.ring(n.p[0], n.p[2], Math.max(5 * dpr, n.r * this.view.scale));
        }
        if (kind === 'light' || kind === 'player' || kind === 'empty' || kind === 'model') this.ring(o.p[0], o.p[2], 9 * dpr);
      }
      for (const k of store.selObjects) {
        if (!isChildPointKey(k)) continue;
        const p = getPoint(k);
        ctx.strokeStyle = SELECTED;
        ctx.lineWidth = 2.5 * dpr;
        if (p) this.ring(p[0], p[1], 8 * dpr);
      }
      return;
    }

    // only the objects selected in object mode, only what is on screen (looked up in the spatial grid)
    const ids = editableIds();
    if (!ids.size) return;
    const [x0, z0, x1, z1] = this.viewRect();
    if (mode === 'edge') {
      for (const e of edgesInRect(x0, z0, x1, z1)) {
        if (!ids.has(e.id)) continue;
        const on = store.selEdges.has(e.key);
        ctx.strokeStyle = on ? SELECTED : 'rgba(255,255,255,0.35)';
        ctx.lineWidth = (on ? 3.5 : 1) * dpr;
        this.edge(e);
      }
      return;
    }
    for (const p of pointsInRect(x0, z0, x1, z1)) {
      if (CHILD_LISTS.has(p.list) || !ids.has(p.id)) continue; // height points and lights are objects, not vertices
      const on = store.selVertices.has(p.key);
      this.handle(p.x, p.z, on, p.list === 'heights' || p.list === 'nodes', on ? HANDLE : 4.5);
    }
  }

  /** Blender-style pivot: a ring with a cross, orange when you placed it yourself. */
  drawPivot() {
    const p = pivot();
    if (!p || store.tool.name !== 'select') return;
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const [sx, sy] = this.toScreen(p[0], p[1]);
    const r = 8 * dpr;
    if (store.xtool === 'scale' || store.xtool === 'move') this.drawAxisArrows(sx, sy);
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    this.pivotShape(sx, sy, r);
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = store.pivot ? ACCENT : '#fff';
    this.pivotShape(sx, sy, r);

    const t = this.xform;
    if (t && (t.type === 'rotate' || t.type === 'scale')) {
      // dashed line from the pivot to the mouse: rotate/scale are measured along it
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(this.mouse.sx, this.mouse.sy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (t?.axis) {
      // the locked axis through the pivot (x red, z green, like Blender's x/y)
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = t.axis === 'x' ? '#e05050' : '#60c060';
      ctx.beginPath();
      if (t.axis === 'x') {
        ctx.moveTo(0, sy);
        ctx.lineTo(this.canvas.width, sy);
      } else {
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, this.canvas.height);
      }
      ctx.stroke();
    }
  }

  /**
   * Move / scale tool: an x arrow (red, +x = right) and a z arrow (green, +z = down) from the pivot; dragging one moves /
   * scales along that axis only. Move tool + only cave chambers / area height points selected: also a y arrow (blue,
   * up on screen) that changes their height. The active / hovered one is drawn thicker. Tips: square = scale, triangle
   * = move.
   */
  drawAxisArrows(sx, sy) {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const tool = store.xtool;
    const hover = this.xform && this.xform.type === tool ? this.xform.axis : !this.xform && this.mouse ? this.axisArrowAt(this.mouse) : null;
    const arrows = [['x', 1, 0, '#e05050'], ['z', 0, 1, '#60c060']];
    if (tool === 'move' && heightKeys().length) arrows.push(['y', 0, -1, '#5a8ef0']);
    for (const [axis, dx, dy, color] of arrows) {
      const ex = sx + dx * ARROW.end * dpr;
      const ey = sy + dy * ARROW.end * dpr;
      const on = hover === axis;
      for (const [w, stroke] of [[(on ? 6 : 4.5) * dpr, 'rgba(0,0,0,0.7)'], [(on ? 3.5 : 2) * dpr, color]]) {
        ctx.lineWidth = w;
        ctx.strokeStyle = stroke;
        ctx.beginPath();
        ctx.moveTo(sx + dx * ARROW.start * dpr, sy + dy * ARROW.start * dpr);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      const h = (on ? 7 : 5.5) * dpr;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeStyle = '#000';
      if (tool === 'scale') {
        ctx.fillRect(ex - h, ey - h, h * 2, h * 2);
        ctx.strokeRect(ex - h, ey - h, h * 2, h * 2);
      } else {
        // arrow head pointing along the axis
        ctx.beginPath();
        ctx.moveTo(ex + dx * h * 1.6, ey + dy * h * 1.6);
        ctx.lineTo(ex - dy * h, ey + dx * h);
        ctx.lineTo(ex + dy * h, ey - dx * h);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      this.label(axis.toUpperCase(), ex + dx * 18 * dpr + (axis === 'y' ? 14 * dpr : 0), ey + dy * 20 * dpr + 4 * dpr);
    }
  }

  /** Move / scale tool: which axis arrow (or its tip) is under the mouse, or null. */
  axisArrowAt(pos) {
    const p = pivot();
    if (!p || (store.xtool !== 'scale' && store.xtool !== 'move')) return null;
    const dpr = devicePixelRatio;
    const [sx, sy] = this.toScreen(p[0], p[1]);
    const near = 8 * dpr;
    // along the arrow (from its start to just past the tip), and close to its line
    const ax = pos.sx - sx;
    const ay = pos.sy - sy;
    if (ax > ARROW.start * dpr && ax < (ARROW.end + 12) * dpr && Math.abs(ay) < near) return 'x';
    if (ay > ARROW.start * dpr && ay < (ARROW.end + 12) * dpr && Math.abs(ax) < near) return 'z';
    if (store.xtool === 'move' && -ay > ARROW.start * dpr && -ay < (ARROW.end + 12) * dpr && Math.abs(ax) < near && heightKeys().length) return 'y';
    return null;
  }

  pivotShape(sx, sy, r) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      ctx.moveTo(sx + dx * r * 0.4, sy + dy * r * 0.4);
      ctx.lineTo(sx + dx * r * 1.6, sy + dy * r * 1.6);
    }
    ctx.stroke();
  }

  drawTool() {
    const t = store.tool;
    if (t.name !== 'draw') return;
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const pts = [...t.points, [this.mouse.x, this.mouse.z]];
    this.curve(pts, t.kind !== 'line' && t.points.length >= 2);
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = ACCENT;
    ctx.stroke();
    ctx.setLineDash([]);
    t.points.forEach(([x, z], i) => this.handle(x, z, i === 0));
  }

  drawMarquee() {
    const d = this.drag;
    if (d?.type !== 'marquee') return;
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const x = Math.min(d.sx, this.mouse.sx);
    const y = Math.min(d.sy, this.mouse.sy);
    const w = Math.abs(this.mouse.sx - d.sx);
    const h = Math.abs(this.mouse.sy - d.sy);
    ctx.fillStyle = d.op === 'sub' ? 'rgba(255, 90, 70, 0.12)' : 'rgba(240, 181, 74, 0.12)';
    ctx.fillRect(x, y, w, h);
    ctx.setLineDash([5 * dpr, 3 * dpr]);
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = d.op === 'sub' ? '#ff6a50' : ACCENT;
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }

  drawInfo() {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const { x, z } = this.mouse;
    let text = `${store.xtool}  x ${x.toFixed(0)}  z ${z.toFixed(0)}`;
    if (store.terrain && x >= 0 && z >= 0 && x <= WORLD && z <= WORLD) text += `  ground ${store.terrain.heightmap.sample(x, z).toFixed(1)} m`;
    const n = modeSet().size;
    if (n) text += `   ${n} ${{ object: ['object', 'objects'], edge: ['edge', 'edges'], vertex: ['vertex', 'vertices'] }[store.selMode][n > 1 ? 1 : 0]} selected`;
    if (this.xform?.text) text += `   ${this.xform.text}`;
    ctx.font = `${12 * dpr}px ui-monospace, Consolas, monospace`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(8 * dpr, this.canvas.height - 26 * dpr, ctx.measureText(text).width + 12 * dpr, 20 * dpr);
    ctx.fillStyle = '#ddd';
    ctx.fillText(text, 14 * dpr, this.canvas.height - 12 * dpr);
  }

  path(points, closed) {
    const { ctx } = this;
    ctx.beginPath();
    points.forEach(([x, z], i) => {
      const [sx, sy] = this.toScreen(x, z);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    if (closed) ctx.closePath();
  }

  /** An area outline (closed) or a line (open) as its smooth curve (sharp points stay corners). */
  curve(points, closed) {
    if (points.length < 3 && closed) return this.path(points, closed);
    this.path(outlineOf(points, closed), closed);
  }

  /** One edge: its curved piece for areas and lines, a straight segment otherwise (cave tunnels). */
  edge(e) {
    if (!e.path) return this.segment(e.ax, e.az, e.bx, e.bz);
    this.path(e.path, false);
    this.ctx.stroke();
  }

  segment(ax, az, bx, bz) {
    const { ctx } = this;
    const [x0, y0] = this.toScreen(ax, az);
    const [x1, y1] = this.toScreen(bx, bz);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  ring(x, z, r) {
    const { ctx } = this;
    const [sx, sy] = this.toScreen(x, z);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  handle(x, z, active, round = false, size = HANDLE) {
    const { ctx } = this;
    const [sx, sy] = this.toScreen(x, z);
    const s = size * devicePixelRatio;
    ctx.fillStyle = active ? SELECTED : '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1 * devicePixelRatio;
    ctx.beginPath();
    if (round) ctx.arc(sx, sy, s / 2 + 0.5, 0, Math.PI * 2);
    else ctx.rect(sx - s / 2, sy - s / 2, s, s);
    ctx.fill();
    ctx.stroke();
  }

  /**
   * A cave tunnel seen from above, as wide as it is built: the radius runs from ra at the first point to rb at the
   * last, by length along the 3D path; the outline is offset sideways by the
   * radius at each point (at a bend: along the average of the two directions).
   */
  tunnelShape(pts, ra, rb) {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const len = [0];
    for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
    const total = len[len.length - 1] || 1;
    const left = [];
    const right = [];
    for (let i = 0; i < pts.length; i++) {
      // direction in the map plane: from the previous to the next point
      const p = pts[Math.max(0, i - 1)];
      const q = pts[Math.min(pts.length - 1, i + 1)];
      let dx = q[0] - p[0];
      let dz = q[2] - p[2];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      const r = Math.max((1 * dpr) / this.view.scale, ra + ((rb - ra) * len[i]) / total); // at least 1 px
      left.push(this.toScreen(pts[i][0] - dz * r, pts[i][2] + dx * r));
      right.push(this.toScreen(pts[i][0] + dz * r, pts[i][2] - dx * r));
    }
    ctx.beginPath();
    [...left, ...right.reverse()].forEach(([sx, sy], k) => (k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(200, 200, 200, 0.35)';
    ctx.fill();
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = 'rgba(220, 220, 220, 0.8)';
    ctx.stroke();
  }

  dot(x, z, r, fill, stroke) {
    const { ctx } = this;
    const [sx, sy] = this.toScreen(x, z);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.lineWidth = 1 * devicePixelRatio;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  }

  triangle(sx, sy, s, color) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(sx, sy - s);
    ctx.lineTo(sx + s, sy + s * 0.8);
    ctx.lineTo(sx - s, sy + s * 0.8);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1 * devicePixelRatio;
    ctx.stroke();
  }

  label(text, sx, sy) {
    const { ctx } = this;
    const dpr = devicePixelRatio;
    ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeText(text, sx, sy);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, sx, sy);
    ctx.textAlign = 'left';
  }

  // ------------------------------------------------------------ hit testing (all through the spatial grid)

  /**
   * What a click hits in the current selection mode: { key, active } or null.
   * active = what the properties panel shows (object + clicked part).
   */
  hitInMode(pos, { cycle = false } = {}) {
    if (store.selMode === 'vertex') {
      const ids = editableIds();
      const p = nearestPoint(pos.x, pos.z, this.px(HANDLE), { filter: (q) => !CHILD_LISTS.has(q.list) && ids.has(q.id) });
      if (!p) return null;
      const type = partTypeOf(p.list);
      return { key: p.key, active: { kind: p.kind, id: p.id, part: type ? { type, index: p.index } : undefined } };
    }
    if (store.selMode === 'edge') {
      const ids = editableIds();
      const e = nearestEdge(pos.x, pos.z, this.px(6), { filter: (ed) => ids.has(ed.id) });
      return e ? { key: e.key, active: { kind: e.kind, id: e.id } } : null;
    }
    const scope = this.selectionScope();
    if (!cycle) {
      // pressing with Move / Rotate / Scale: the selection itself first (to drag it), else what a click selects
      return this.objectCandidates(pos, null).find((c) => store.selObjects.has(c.key)) ?? this.objectCandidates(pos, scope)[0] ?? null;
    }
    // Clicking the same spot again (within a few pixels) while the previous pick is still the selection
    // goes to the next object there (any object): overlapping unrelated objects can all be reached.
    const last = this.lastPick;
    const [sx, sy] = this.toScreen(pos.x, pos.z);
    const same = last && Math.hypot(last.sx - sx, last.sy - sy) < 15 * devicePixelRatio && store.selObjects.size === 1 && store.selObjects.has(last.key);
    let pick;
    if (same) {
      const all = this.objectCandidates(pos, null);
      const i = all.findIndex((c) => c.key === last.key);
      pick = all[(i + 1) % all.length];
      if (all.length > 1) this.onStatus(`${all.indexOf(pick) + 1} of ${all.length} objects here (click again for the next one).`);
    } else {
      // otherwise: nothing selected = any object; something selected = only its children (at any depth);
      // a click on none of them deselects (then the next click can pick any object)
      pick = this.objectCandidates(pos, scope)[0];
      if (!pick && scope.ids.size) this.onStatus('Deselected: with an object selected only its children can be clicked. Click again to pick any object.');
    }
    this.lastPick = pick ? { sx, sy, key: pick.key } : null;
    return pick ?? null;
  }

  /**
   * Object mode: what a click at pos can select, best first, no duplicates.
   * scope null (or nothing selected): any object, any height point. Otherwise only the descendants of the selected
   * objects (children, their children, ...) and the height points of the selected areas and descendant areas.
   * @param {{ ids: Set<string>, desc: Set<string> } | null} scope  see selectionScope
   */
  objectCandidates(pos, scope) {
    const out = [];
    const seen = new Set();
    const push = (c) => {
      if (c && !seen.has(c.key)) {
        seen.add(c.key);
        out.push(c);
      }
    };
    const limit = scope?.ids.size ? scope : null;
    const okObject = (id) => !limit || limit.desc.has(id);
    const okHeights = (id) => !limit || limit.desc.has(id) || limit.ids.has(id);
    // height points: the point is selected, its area shown in the panel
    for (const h of pointsNear(pos.x, pos.z, this.px(HANDLE + 2), { filter: (p) => p.list === 'heights' && okHeights(p.id) })) {
      push({ key: h.key, active: { kind: 'area', id: h.id, part: { type: 'height', index: h.index } } });
    }
    for (const c of this.objectHits(pos, okObject)) push(c);
    return out;
  }

  /**
   * Objects at pos whose id passes accept(id), best first:
   *   1. position points (lights, player, empties), cave chambers (anywhere inside the circle)
   *   2. lines (anywhere on the line's width) and cave tunnels
   *   3. areas: anywhere inside the (curved) outline; smaller areas first (they lie on top of bigger ones)
   */
  objectHits(pos, accept) {
    const r = this.px(12);
    const hits = [];
    const widthOf = new Map(listOf('line').map((l) => [l.id, l.width / 2 + (l.edge ?? 0)]));
    const reach = Math.max(r, ...widthOf.values());
    for (const e of edgesNear(pos.x, pos.z, reach, { objectOnly: true, filter: (ed) => ed.kind !== 'area' && accept(ed.id) })) {
      if (e.d > Math.max(r, widthOf.get(e.id) ?? 0)) continue;
      hits.push({ d: e.d, key: objectKey(e.kind, e.id), active: { kind: e.kind, id: e.id } });
    }
    for (const a of listOf('area')) {
      if (!accept(a.id)) continue;
      const outline = outlineOf(a.polygon, true);
      if (!pointInPolygon(pos.x, pos.z, outline)) continue;
      hits.push({ d: 1e6 + Math.abs(polygonArea(outline)), key: objectKey('area', a.id), active: { kind: 'area', id: a.id } });
    }
    const pts = pointsNear(pos.x, pos.z, r, {
      withRadius: true,
      filter: (p) => accept(p.id) && ((p.kind === 'cave' && p.list === 'nodes') || p.list === 'pos'),
    });
    for (const c of pts) {
      const type = partTypeOf(c.list);
      // points win ties against edges (a light sitting on an area border); lights / players / empties also win
      // against the chamber circle they stand in (inside a circle counts as distance 0)
      hits.push({ d: c.d - (c.list === 'pos' ? 1 : 1e-3), key: objectKey(c.kind, c.id), active: { kind: c.kind, id: c.id, part: type ? { type, index: c.index } : undefined } });
    }
    hits.sort((a, b) => a.d - b.d);
    const seen = new Set();
    return hits.filter((h) => !seen.has(h.key) && seen.add(h.key));
  }

  /**
   * The object-mode selection as ids (a selected height point counts as its area) and all their descendants
   * (children, their children, ...; without the selected ones themselves): what clicks may select next.
   */
  selectionScope() {
    const ids = new Set();
    if (store.selMode === 'object') for (const k of store.selObjects) ids.add(parseKey(k).id);
    const desc = new Set();
    for (const id of ids) for (const d of withDescendants(id)) if (!ids.has(d)) desc.add(d);
    return { ids, desc };
  }

  // ------------------------------------------------------------ inserting a point on an edge (T)

  /** T in vertex mode: a new chamber branching off the selected chamber (nearest the mouse if several). */
  startBranch() {
    let best = null;
    for (const k of store.selVertices) {
      const { kind, id, list, index } = parseKey(k);
      if (kind !== 'cave' || list !== 'nodes') continue;
      const cave = listOf('cave').find((c) => c.id === id);
      const n = cave?.nodes[index];
      if (!n) continue;
      const d = Math.hypot(n.p[0] - this.mouse.x, n.p[2] - this.mouse.z);
      if (!best || d < best.d) best = { cave, index, d };
    }
    if (!best) {
      this.onStatus('New chamber: vertex mode (3), select a cave chamber, then press T.');
      return;
    }
    if (this.xform) this.cancelTransform();
    const n = best.cave.nodes[best.index];
    this.branch = { caveId: best.cave.id, index: best.index, x: n.p[0], z: n.p[2] };
    this.onStatus('New chamber: move the mouse to place it, click or Enter adds it with a tunnel, Esc cancels.');
    this.requestDraw();
  }

  finishBranch() {
    const br = this.branch;
    this.branch = null;
    const cave = listOf('cave').find((c) => c.id === br.caveId);
    const from = cave?.nodes[br.index];
    if (!cave || !from) return;
    const ids = new Set(cave.nodes.map((n) => n.id));
    let k = cave.nodes.length + 1;
    while (ids.has(`n${k}`)) k++;
    const id = `n${k}`;
    const r1 = (v) => Math.round(v * 10) / 10;
    edit(() => {
      cave.nodes.push({ id, p: [r1(br.x), from.p[1], r1(br.z)], r: from.r });
      cave.tunnels ??= [];
      cave.tunnels.push({ from: from.id, to: id });
    });
    selectNewPoint('cave', cave.id, 'nodes', cave.nodes.length - 1);
    this.onStatus(`Chamber ${id} added with a tunnel from ${from.id}. T again to continue, Ctrl+Z undoes it.`);
    this.requestDraw();
  }

  drawBranch() {
    const br = this.branch;
    if (!br) return;
    const n = listOf('cave').find((c) => c.id === br.caveId)?.nodes[br.index];
    if (!n) return;
    const { ctx } = this;
    const dpr = devicePixelRatio;
    const [ax, ay] = this.toScreen(n.p[0], n.p[2]);
    const [bx, by] = this.toScreen(br.x, br.z);
    ctx.strokeStyle = INSERT;
    ctx.lineWidth = 2.5 * dpr;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.setLineDash([]);
    this.dot(br.x, br.z, 6 * dpr, INSERT);
  }

  /** T in edge mode: start inserting a point on the selected edge nearest the mouse. */
  startInsert() {
    if (store.selMode !== 'edge' || !store.selEdges.size) {
      this.onStatus('Insert a point: edge mode (2), select an edge, then press T.');
      return;
    }
    if (this.xform) this.cancelTransform();
    const ids = editableIds();
    let best = null;
    for (const { kind, o } of allObjects()) {
      if (!ids.has(o.id)) continue;
      for (const e of edgesOf(kind, o)) {
        if (!store.selEdges.has(e.key)) continue;
        const path = e.path ?? [[e.ax, e.az], [e.bx, e.bz]];
        const hit = projectOnPath(path, this.mouse.x, this.mouse.z);
        if (!best || hit.d < best.hit.d) best = { kind, o, e, path, hit };
      }
    }
    if (!best) return this.onStatus('The selected edges belong to no editable object.');
    this.insert = { kind: best.kind, id: best.o.id, edge: best.e, path: best.path, x: best.hit.x, z: best.hit.z };
    this.onStatus('Insert a point: move the mouse along the edge, click or Enter keeps it, Esc cancels.');
    this.requestDraw();
  }

  /** The point slides along the edge under the mouse. */
  moveInsert(pos) {
    const ins = this.insert;
    const hit = projectOnPath(ins.path, pos.x, pos.z);
    // not right on the ends (a point on top of an existing one)
    const ends = [ins.path[0], ins.path[ins.path.length - 1]];
    if (ends.some((q) => Math.hypot(q[0] - hit.x, q[1] - hit.z) < 0.5)) return;
    ins.x = hit.x;
    ins.z = hit.z;
    this.requestDraw();
  }

  finishInsert() {
    const ins = this.insert;
    this.insert = null;
    const obj = listOf(ins.kind).find((o) => o.id === ins.id);
    if (!obj) return;
    const r1 = (v) => Math.round(v * 10) / 10;
    const [x, z] = [r1(ins.x), r1(ins.z)];
    store.selEdges.clear();
    if (ins.kind === 'cave') {
      // split the tunnel: a new chamber on it (height and radius in between), two tunnels
      const ti = Number(ins.edge.key.split('/').pop());
      const t = obj.tunnels[ti];
      const a = obj.nodes.find((n) => n.id === t.from);
      const b = obj.nodes.find((n) => n.id === t.to);
      const len2 = (b.p[0] - a.p[0]) ** 2 + (b.p[2] - a.p[2]) ** 2;
      const along = (q) => (len2 ? ((q[0] - a.p[0]) * (b.p[0] - a.p[0]) + (q[2] - a.p[2]) * (b.p[2] - a.p[2])) / len2 : 0.5);
      const f = Math.min(1, Math.max(0, along([x, 0, z])));
      const ids = new Set(obj.nodes.map((n) => n.id));
      let k = obj.nodes.length + 1;
      while (ids.has(`n${k}`)) k++;
      const id = `n${k}`;
      edit(() => {
        obj.nodes.push({ id, p: [x, r1(a.p[1] + (b.p[1] - a.p[1]) * f), z], r: r1(a.r + (b.r - a.r) * f) });
        const via = t.via ?? [];
        const first = via.filter((v) => along(v) < f);
        const second = via.filter((v) => along(v) >= f);
        obj.tunnels.splice(ti, 1, { from: t.from, to: id, ...(first.length ? { via: first } : {}) }, { from: id, to: t.to, ...(second.length ? { via: second } : {}) });
      });
      store.selEdges.add(`cave/${obj.id}/tunnel/${ti}`);
      store.selEdges.add(`cave/${obj.id}/tunnel/${ti + 1}`);
      this.onStatus(`Chamber ${id} added (tunnel split). T again for another point, Ctrl+Z undoes it.`);
    } else {
      const list = obj.polygon ? 'polygon' : 'points';
      const pts = obj[list];
      const i = Number(ins.edge.key.split('/').pop().split('-')[0]);
      edit(() => pts.splice(i + 1, 0, [x, z]));
      const n = pts.length;
      store.selEdges.add(`${ins.kind}/${obj.id}/${list}/${i}-${i + 1}`);
      store.selEdges.add(`${ins.kind}/${obj.id}/${list}/${i + 1}-${(i + 2) % n}`);
      this.onStatus('Point added. T again for another one, Ctrl+Z undoes it.');
    }
    emit('selection');
    this.requestDraw();
  }

  cancelInsert() {
    this.insert = null;
    this.onStatus('Cancelled.');
    this.requestDraw();
  }

  drawInsert() {
    const ins = this.insert;
    if (!ins) return;
    const { ctx } = this;
    const dpr = devicePixelRatio;
    ctx.strokeStyle = INSERT;
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    ins.path.forEach(([x, z], k) => {
      const [sx, sy] = this.toScreen(x, z);
      if (k) ctx.lineTo(sx, sy);
      else ctx.moveTo(sx, sy);
    });
    ctx.stroke();
    this.dot(ins.x, ins.z, 6 * dpr, INSERT);
  }

  // ------------------------------------------------------------ mouse

  onDown(e) {
    const pos = this.eventPos(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.ctrl = e.ctrlKey || e.metaKey;

    // right / middle button: always pan
    if (e.button === 1 || e.button === 2) {
      this.drag = { type: 'pan', sx: pos.sx, sy: pos.sy, cx: this.view.cx, cz: this.view.cz };
      return;
    }
    if (e.button !== 0) return;
    if (this.insert) return this.finishInsert(); // T: the click keeps the inserted point
    if (this.branch) return this.finishBranch(); // T on a chamber: the click adds the new one
    if (this.xform) {
      // a running extrusion follows the mouse without a button held: a click confirms it
      if (this.xform.modal) this.confirmTransform();
      return;
    }
    const t = store.tool;
    const x = Math.round(pos.x);
    const z = Math.round(pos.z);

    // a creation tool (new area / path / cave, add height point, ...) takes the click
    if (t.name === 'draw') {
      const first = t.points[0];
      const closing = t.kind !== 'line' && t.points.length >= 3 && first && Math.hypot(first[0] - pos.x, first[1] - pos.z) <= this.px(HANDLE);
      if (closing) this.finishDraw();
      else {
        t.points.push([x, z]);
        this.requestDraw();
      }
      return;
    }
    if (t.name !== 'select') {
      this.toolClick(t.name, x, z, pos);
      return;
    }

    if (store.xtool === 'pivot') {
      // pivot tool: the pivot jumps to the mouse and follows it while dragging
      store.pivot = [Math.round(pos.x), Math.round(pos.z)];
      this.drag = { type: 'pivot' };
      this.requestDraw();
      return;
    }

    const op = e.shiftKey ? 'add' : e.ctrlKey || e.metaKey ? 'sub' : 'replace';
    if (store.xtool === 'select') {
      // click = select, drag = rectangle; both decided on mouse up / move
      this.drag = { type: 'select', sx: pos.sx, sy: pos.sy, x: pos.x, z: pos.z, op };
      return;
    }

    // move / scale: pressing on an axis arrow moves / scales the selection along that axis only (y: height)
    const arrow = (store.xtool === 'scale' || store.xtool === 'move') && modeSet().size ? this.axisArrowAt(pos) : null;
    if (arrow) {
      this.startTransform(store.xtool, pos);
      if (this.xform) this.xform.axis = arrow;
      return;
    }

    // move / rotate / scale: transform the selection (pressing on something unselected selects it first)
    const hit = this.hitInMode(pos);
    const set = modeSet();
    if (hit && !set.has(hit.key)) {
      set.clear();
      set.add(hit.key);
      store.pivot = null;
      select(hit.active);
    }
    if (!set.size) {
      this.onStatus('Nothing selected: press on something to transform it, or Q to select first.');
      return;
    }
    this.startTransform(store.xtool, pos);
  }

  onMove(e) {
    const pos = this.eventPos(e);
    this.mouse = pos;
    this.ctrl = e.ctrlKey || e.metaKey;
    const d = this.drag;
    if (d?.type === 'pan') {
      // panning also works during an extrusion (right mouse)
      this.view.cx = d.cx - (pos.sx - d.sx) / this.view.scale;
      this.view.cz = d.cz - (pos.sy - d.sy) / this.view.scale;
      this.requestDraw();
      return;
    }
    if (this.insert) return this.moveInsert(pos);
    if (this.branch) {
      this.branch.x = pos.x;
      this.branch.z = pos.z;
      this.requestDraw();
      return;
    }
    if (this.xform) {
      this.updateTransform(pos);
      return;
    }
    if (d?.type === 'pivot') {
      store.pivot = [Math.round(pos.x), Math.round(pos.z)];
    } else if (d?.type === 'select' && Math.hypot(pos.sx - d.sx, pos.sy - d.sy) > 3 * devicePixelRatio) {
      d.type = 'marquee';
    }
    this.requestDraw();
  }

  onUp() {
    const d = this.drag;
    this.drag = null;
    if (this.xform) {
      // a drag transform ends with the button; an extrusion waits for a click
      if (!this.xform.modal && d?.type !== 'pan') this.confirmTransform();
      return;
    }
    if (d?.type === 'marquee') this.applyMarquee(d);
    else if (d?.type === 'select') this.applyClick(d);
    this.requestDraw();
  }

  /** Select tool, plain click: the thing under the mouse (Shift/Ctrl: toggle it). */
  applyClick(d) {
    const hit = this.hitInMode(d, { cycle: d.op === 'replace' });
    const set = modeSet();
    store.pivot = null;
    if (d.op === 'replace') {
      set.clear();
      if (hit) set.add(hit.key);
    } else if (hit) {
      if (set.has(hit.key)) set.delete(hit.key);
      else set.add(hit.key);
    }
    select(hit && set.has(hit.key) ? hit.active : set.size ? store.selection : null);
  }

  /** Select tool, rectangle: points inside / edges touching / objects with an edge touching. */
  applyMarquee(d) {
    const x0 = Math.min(d.x, this.mouse.x);
    const x1 = Math.max(d.x, this.mouse.x);
    const z0 = Math.min(d.z, this.mouse.z);
    const z1 = Math.max(d.z, this.mouse.z);
    const set = modeSet();
    const scope = this.selectionScope(); // before clearing: a rectangle also selects only children of the selection
    if (d.op === 'replace') set.clear();
    store.pivot = null;
    const found = new Set();
    if (store.selMode === 'vertex') {
      const ids = editableIds();
      for (const p of pointsInRect(x0, z0, x1, z1)) if (!CHILD_LISTS.has(p.list) && ids.has(p.id)) found.add(p.key);
    } else if (store.selMode === 'edge') {
      const ids = editableIds();
      for (const e of edgesInRect(x0, z0, x1, z1)) if (ids.has(e.id)) found.add(e.key);
    } else {
      // nothing selected: any object touching the rectangle; something selected: only its descendants
      // (+ height points of the selected / descendant areas)
      const limit = scope.ids.size ? scope : null;
      const kindOf = new Map(allObjects().map(({ kind, o }) => [o.id, kind]));
      const take = (id) => (!limit || limit.desc.has(id)) && found.add(objectKey(kindOf.get(id), id));
      for (const e of edgesInRect(x0, z0, x1, z1, { objectOnly: true })) take(e.id);
      for (const p of pointsInRect(x0, z0, x1, z1)) {
        if (p.list === 'heights') {
          if (limit && (limit.ids.has(p.id) || limit.desc.has(p.id))) found.add(p.key);
        } else if ((p.kind === 'cave' && p.list === 'nodes') || p.list === 'pos') take(p.id);
      }
    }
    for (const k of found) {
      if (d.op === 'sub') set.delete(k);
      else set.add(k);
    }
    if (!set.size) select(null);
    else emit('selection');
    this.onStatus(`${set.size} selected.`);
  }

  onWheel(e) {
    e.preventDefault();
    const pos = this.eventPos(e);
    const factor = Math.exp(-e.deltaY * 0.0015);
    this.view.scale = Math.min(40, Math.max(0.05, this.view.scale * factor));
    // keep the point under the cursor in place
    const [x, z] = this.toWorld(pos.sx, pos.sy);
    this.view.cx += pos.x - x;
    this.view.cz += pos.z - z;
    this.requestDraw();
  }

  // ------------------------------------------------------------ tools, modes, selection helpers

  /** @param {'select' | 'move' | 'rotate' | 'scale' | 'pivot'} tool */
  setTool(tool) {
    if (this.xform) this.cancelTransform();
    store.xtool = tool;
    this.canvas.style.cursor = CURSORS[tool];
    emit('tool');
    const help = {
      select: 'Select (Q): click, or drag a rectangle. Shift adds, Ctrl removes.',
      move: 'Move (W): drag to move the selection. X / Z lock an axis, Ctrl snaps to 10 m.',
      rotate: 'Rotate (E): drag around the pivot (D places the pivot). Ctrl snaps to 15°.',
      scale: 'Scale (R): drag away from / toward the pivot; drag the red X / green Z arrow to scale one axis only. Ctrl snaps to 0.1.',
      pivot: 'Pivot (D): click or drag to place the center for rotate / scale. C puts it back in the middle of the selection.',
    }[tool];
    this.onStatus(help);
  }

  setSelMode(mode) {
    if (this.xform) this.cancelTransform();
    store.selMode = mode;
    store.pivot = null;
    pruneSelection(); // vertices / edges of objects that are no longer selected
    emit('selection');
    const name = { object: 'Object', edge: 'Edge', vertex: 'Vertex' }[mode];
    if (mode !== 'object' && !editableIds().size) this.onStatus(`${name} mode: select an object first (Object mode, 1), then only its ${mode === 'edge' ? 'edges' : 'vertices'} can be edited.`);
    else this.onStatus(`${name} mode.`);
  }

  selectAll() {
    const set = modeSet();
    set.clear();
    const ids = editableIds();
    for (const { kind, o } of allObjects()) {
      if (store.selMode !== 'object' && !ids.has(o.id)) continue;
      if (store.selMode === 'vertex') for (const p of pointsOf(kind, o)) !CHILD_LISTS.has(p.list) && set.add(p.key);
      else if (store.selMode === 'edge') for (const e of edgesOf(kind, o)) set.add(e.key);
      else set.add(objectKey(kind, o.id));
    }
    store.pivot = null;
    emit('selection');
  }

  resetPivot() {
    store.pivot = null;
    emit('selection');
  }

  // ------------------------------------------------------------ move / rotate / scale (one mouse drag)

  /** @param {'move' | 'rotate' | 'scale'} type */
  startTransform(type, start) {
    const keys = transformKeys();
    if (!keys.length) return;
    this.xform = {
      type,
      keys,
      startPos: new Map(keys.map((k) => [k, /** @type {number[]} */ (getPoint(k))])),
      pivot: /** @type {number[]} */ (pivot()),
      startPivot: store.pivot,
      mouse0: [start.x, start.z],
      screen0: start.sy, // the y arrow drags in screen pixels
      startHeights: new Map(heightKeys().map((k) => [k, getHeight(k)])),
      axis: null,
      moved: false,
      text: '',
      // players being rotated turn with the rotation (their facing direction)
      startYaw: new Map(listOf('player').filter((pl) => keys.includes(pointKey('player', pl.id, 'pos', 0))).map((pl) => [pl.id, pl.yaw ?? 0])),
      // placed models too (where their front faces)
      startModelYaw: new Map(listOf('model').filter((m) => keys.includes(pointKey('model', m.id, 'pos', 0))).map((m) => [m.id, m.yaw ?? 0])),
      followers: heightFollowers(keys),
    };
    beginDrag(); // one undo step for the whole drag
  }

  updateTransform(pos) {
    const t = this.xform;
    if (!t) return;
    const [px, pz] = t.pivot;
    const [m0x, m0z] = t.mouse0;
    const snap = this.ctrl;
    let fn;
    if (t.type === 'move' && t.axis === 'y') {
      // height only: up on screen = higher
      let dh = (t.screen0 - pos.sy) * (HEIGHT_PER_PX / devicePixelRatio);
      dh = snap ? Math.round(dh) : Math.round(dh * 10) / 10;
      t.moved = true;
      t.text = `height ${dh >= 0 ? '+' : ''}${dh} m`;
      edit(() => {
        for (const [k, h0] of t.startHeights) setHeight(k, Math.round((h0 + dh) * 10) / 10);
      }, { coalesce: true });
      return;
    }
    if (t.type === 'move') {
      let dx = pos.x - m0x;
      let dz = pos.z - m0z;
      if (t.axis === 'x') dz = 0;
      if (t.axis === 'z') dx = 0;
      const step = snap ? 10 : 1;
      dx = Math.round(dx / step) * step;
      dz = Math.round(dz / step) * step;
      fn = (x, z) => [x + dx, z + dz];
      t.delta = [dx, dz];
      t.text = `move ${dx}, ${dz} m`;
    } else if (t.type === 'rotate') {
      let a = Math.atan2(pos.z - pz, pos.x - px) - Math.atan2(m0z - pz, m0x - px);
      if (snap) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      const c = Math.cos(a);
      const s = Math.sin(a);
      fn = (x, z) => [px + (x - px) * c - (z - pz) * s, pz + (x - px) * s + (z - pz) * c];
      t.angle = a;
      let deg = ((a * 180) / Math.PI) % 360;
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;
      t.text = `rotate ${deg.toFixed(1)}°`;
    } else {
      // one axis (arrow or X / Z key): the distance from the pivot along that axis; else the distance itself
      let f =
        t.axis === 'x' && Math.abs(m0x - px) > 1e-3 ? (pos.x - px) / (m0x - px)
        : t.axis === 'z' && Math.abs(m0z - pz) > 1e-3 ? (pos.z - pz) / (m0z - pz)
        : Math.hypot(pos.x - px, pos.z - pz) / Math.max(Math.hypot(m0x - px, m0z - pz), 1e-3);
      f = Math.max(0.01, f);
      if (snap) f = Math.max(0.1, Math.round(f * 10) / 10);
      const fx = t.axis === 'z' ? 1 : f;
      const fz = t.axis === 'x' ? 1 : f;
      fn = (x, z) => [px + (x - px) * fx, pz + (z - pz) * fz];
      t.text = `scale ${f.toFixed(2)}×${t.axis ? ` (${t.axis} only)` : ''}`;
    }
    t.moved = true;
    const round = (v) => Math.round(v * 10) / 10;
    edit(
      () => {
        for (const k of t.keys) {
          const [x, z] = /** @type {number[]} */ (t.startPos.get(k));
          const [nx, nz] = fn(x, z);
          setPoint(k, round(nx), round(nz));
        }
        // height points of areas whose corners moved: same weights, new corners
        for (const { area, points } of t.followers) {
          for (const { index, w } of points) {
            let x = 0;
            let z = 0;
            area.polygon.forEach(([px, pz], i) => {
              x += w[i] * px;
              z += w[i] * pz;
            });
            area.heights[index][0] = round(x);
            area.heights[index][1] = round(z);
          }
        }
        if (t.type === 'rotate' && t.startYaw) {
          for (const [id, yaw0] of t.startYaw) {
            const pl = listOf('player').find((o) => o.id === id);
            if (pl) pl.yaw = Math.round((((yaw0 + (t.angle * 180) / Math.PI) % 360) + 360) % 360);
          }
          for (const [id, yaw0] of t.startModelYaw) {
            const m = listOf('model').find((o) => o.id === id);
            if (m) m.yaw = Math.round((((yaw0 + (t.angle * 180) / Math.PI) % 360) + 360) % 360);
          }
        }
      },
      { coalesce: true },
    );
  }

  confirmTransform() {
    const t = this.xform;
    if (!t) return;
    this.xform = null;
    if (!t.moved) {
      store.undo.pop(); // just a click: nothing changed, no undo step
      return;
    }
    // a pivot you placed moves along with a move
    if (t.type === 'move' && t.startPivot && t.delta) store.pivot = [t.startPivot[0] + t.delta[0], t.startPivot[1] + t.delta[1]];
    hooks.settle(); // e.g. lights take their aligned height once the drag ends (part of the same undo step)
    this.onStatus(`${t.text}. Ctrl+Z undoes it.`);
    emit('world');
  }

  cancelTransform() {
    const t = this.xform;
    if (!t) return;
    this.xform = null;
    this.drag = null;
    if (t.moved) {
      edit(() => {
        for (const k of t.keys) {
          const [x, z] = /** @type {number[]} */ (t.startPos.get(k));
          setPoint(k, x, z);
        }
        for (const [k, h0] of t.startHeights ?? []) setHeight(k, h0);
      }, { coalesce: true });
    }
    store.undo.pop(); // nothing changed: drop the undo step taken at the start
    this.onStatus('Cancelled.');
  }

  // ------------------------------------------------------------ creating things

  /** Start drawing a new area or line (parent = the object selected before, if any). */
  startDraw(kind, parent) {
    if (this.xform) this.cancelTransform();
    select(null);
    setTool({ name: 'draw', kind, points: [], parent });
    this.onStatus(`New ${kind}: click to place points. Enter or clicking the first point finishes. Esc cancels.`);
  }

  finishDraw() {
    const t = store.tool;
    if (t.name !== 'draw') return;
    const pts = t.points;
    const min = t.kind === 'line' ? 2 : 3;
    if (pts.length < min) {
      this.onStatus(`A ${t.kind} needs at least ${min} points.`);
      return;
    }
    const id = uniqueId(t.kind);
    const parent = t.parent && allObjects().some(({ o }) => o.id === t.parent) ? { parent: t.parent } : {};
    edit(() => {
      if (t.kind === 'area') {
        const cx = Math.round(pts.reduce((s, p) => s + p[0], 0) / pts.length);
        const cz = Math.round(pts.reduce((s, p) => s + p[1], 0) / pts.length);
        listOf('area').push({ id, type: store.types.types[0].id, polygon: pts, heights: [[cx, cz, this.groundAt(cx, cz)]], edge: 20, ...parent });
      } else if (t.kind === 'line') {
        listOf('line').push({ id, type: 'path', points: pts, width: 4, edge: 3, flatten: 1, carve: 0.3, ...parent });
      }
    });
    setTool({ name: 'select' });
    selectWhole(t.kind, id);
    this.onStatus(`Created ${id}.`);
  }

  /** Height of the current terrain (or of the area model) at x, z, rounded to 0.5 m. */
  groundAt(x, z) {
    const round = (h) => Math.round(h * 2) / 2;
    if (store.terrain) return round(store.terrain.heightmap.sample(x, z));
    const area = selected();
    if (area?.heights?.length) {
      try {
        return round(evalHeightModel(fitHeightModel(area.heights), x, z));
      } catch {
        /* fall through */
      }
    }
    return 50;
  }

  toolClick(name, x, z, pos) {
    const sel = store.selection;
    const obj = selected();
    if (name === 'addHeight') {
      if (sel?.kind !== 'area' || !obj) return setTool({ name: 'select' });
      const h = this.groundAt(x, z);
      edit(() => obj.heights.push([x, z, h]));
      if (store.selMode === 'object') {
        store.selObjects.clear();
        store.selObjects.add(pointKey('area', obj.id, 'heights', obj.heights.length - 1));
      }
      select({ kind: 'area', id: obj.id, part: { type: 'height', index: obj.heights.length - 1 } });
      this.onStatus(`Height point added (${h} m, taken from the current ground). Keep clicking to add more, Esc to stop.`);
    } else if (name === 'placeLight') {
      // a new light is parented to the object that was active (e.g. a camp area), so it moves with it
      const parent = store.tool.parent;
      const id = uniqueId('light');
      edit(() => listOf('light').push({ id, p: [x, Math.round(this.groundAt(x, z) + 2), z], color: '#ffa860', intensity: 2, range: 12, ...(parent ? { parent } : {}) }));
      setTool({ name: 'select' });
      selectWhole('light', id);
      const y = listOf('light').find((l) => l.id === id)?.p[1];
      this.onStatus(`Created ${id}${parent ? ` under ${parent}, y ${y} m (follows the parent, see Hierarchy)` : `, y ${y} m`}. Build Lighting (top bar) to see it in the game.`);
    } else if (name === 'placePlayer') {
      // the one player start; parented like a light, standing on the ground
      const parent = store.tool.parent;
      edit(() => listOf('player').push({ id: uniqueId('player'), p: [x, this.groundAt(x, z), z], yaw: 0, ...(parent ? { parent } : {}) }));
      setTool({ name: 'select' });
      const pl = listOf('player')[0];
      selectWhole('player', pl.id);
      this.onStatus(`Player start placed at y ${pl.p[1]} m. Rotate it (E) or type the yaw to set where it looks; ▶ plays from here.`);
    } else if (name === 'placeModel') {
      // a hand-placed model; the last model placed (or a house) is the default, change it in the panel
      const parent = store.tool.parent;
      const id = uniqueId('model');
      const groups = [...new Set(store.models.map((m) => m.group ?? m.id))];
      const model = store.lastModel || (groups.includes('house') ? 'house' : (groups[0] ?? 'house'));
      edit(() => listOf('model').push({ id, model, p: [x, this.groundAt(x, z), z], yaw: 0, ...(parent ? { parent } : {}) }));
      setTool({ name: 'select' });
      selectWhole('model', id);
      this.onStatus(`Placed ${model} (${id}). Pick the model and facing in the panel; rotate (E) turns it. Build Geometry puts it in the game.`);
    } else if (name === 'placeEmpty') {
      const parent = store.tool.parent;
      const id = uniqueId('empty');
      edit(() => listOf('empty').push({ id, p: [x, this.groundAt(x, z), z], ...(parent ? { parent } : {}) }));
      setTool({ name: 'select' });
      selectWhole('empty', id);
      this.onStatus(`Created ${id}${parent ? ` under ${parent}` : ''}. Parent other objects to it to move them together.`);
    } else if (name === 'placeCave') {
      // a chamber under the click and one above the ground beside it: their tunnel crosses the ground = the entrance
      const id = uniqueId('cave');
      const ground = this.groundAt(x, z);
      const outGround = this.groundAt(x - 15, z);
      edit(() =>
        listOf('cave').push({
          id,
          seed: Math.floor(Math.random() * 1_000_000),
          nodes: [
            { id: 'n1', p: [x, Math.round(ground - 8), z], r: 5 },
            { id: 'n2', p: [x - 15, Math.round(outGround + 6), z], r: 3 },
          ],
          tunnels: [{ from: 'n1', to: 'n2' }],
          roughness: { amplitude: 0.8, scale: 3 },
          ...(store.tool.parent ? { parent: store.tool.parent } : {}),
        }),
      );
      setTool({ name: 'select' });
      selectWhole('cave', id);
      select({ kind: 'cave', id, part: { type: 'node', index: 0 } });
      this.onStatus(`Created ${id}: a chamber and a tunnel up to an outside chamber (the entrance is where the tunnel meets the ground). Edge mode (2) + T adds chambers on tunnels.`);
    } else if (name === 'connect') {
      const node = sel?.kind === 'cave' && sel.part?.type === 'node' && obj ? obj.nodes[sel.part.index] : null;
      const target = nearestPoint(pos.x, pos.z, this.px(HANDLE), { withRadius: true, filter: (p) => p.kind === 'cave' && p.list === 'nodes' && p.id === obj?.id });
      setTool({ name: 'select' });
      if (!obj || !node || !target) {
        this.onStatus('Connect: click another chamber of the same cave.');
        return;
      }
      const other = obj.nodes[target.index];
      if (other.id === node.id) return;
      edit(() => {
        obj.tunnels ??= [];
        obj.tunnels.push({ from: node.id, to: other.id, r: 2.5 });
      });
      this.onStatus(`Tunnel ${node.id} -> ${other.id} added.`);
    }
  }

  // ------------------------------------------------------------ keyboard

  onKey(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target.closest('input, select, textarea')) return;
    if (!this.canvas.offsetParent) return; // map hidden (3D view)
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (this.insert) {
      // inserting a point (T): Enter keeps it, Esc cancels
      if (e.key === 'Escape') this.cancelInsert();
      else if (e.key === 'Enter') this.finishInsert();
      e.preventDefault();
      return;
    }
    if (this.branch) {
      // a new chamber (T): Enter adds it, Esc cancels
      if (e.key === 'Escape') {
        this.branch = null;
        this.onStatus('Cancelled.');
        this.requestDraw();
      } else if (e.key === 'Enter') this.finishBranch();
      e.preventDefault();
      return;
    }
    if (this.xform) {
      // while dragging a transform
      if (e.key === 'Escape') this.cancelTransform();
      else if ((key === 'x' || key === 'z') && this.xform.type !== 'rotate') {
        this.xform.axis = this.xform.axis === key ? null : key;
        this.updateTransform(this.mouse);
      } else if (e.key === 'Control') {
        this.ctrl = true;
        this.updateTransform(this.mouse);
      }
      e.preventDefault();
      return;
    }

    if (ctrl && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (ctrl && key === 'y') {
      e.preventDefault();
      redo();
    } else if (!ctrl && !e.altKey && TOOL_KEYS[key]) {
      // Q / W / E / R switch the tool until another tool key is pressed
      if (!e.repeat) this.setTool(TOOL_KEYS[key]);
    } else if ((ctrl && key === 'a') || (!ctrl && !e.altKey && key === 'a')) {
      e.preventDefault();
      this.selectAll();
    } else if (e.altKey && key === 'a') {
      e.preventDefault();
      modeSet().clear();
      select(null);
    } else if (!ctrl && (key === '1' || key === '2' || key === '3')) {
      this.setSelMode(/** @type {const} */ (['object', 'edge', 'vertex'])[Number(key) - 1]);
    } else if (!ctrl && key === 't') {
      if (store.selMode === 'vertex') this.startBranch();
      else this.startInsert();
    } else if (!ctrl && !e.altKey && key === 'v') {
      const n = toggleSharp();
      this.onStatus(n ? `${n} point(s): ${n && sharpState().all ? 'sharp corner' : 'smooth curve'}. V toggles, Ctrl+Z undoes it.` : 'Select area or line points first (vertex mode, 3), then V makes them sharp corners or smooth again.');
    } else if (!ctrl && key === 'c') {
      this.resetPivot();
      this.onStatus('Pivot back at the center of the selection.');
    } else if (e.key === 'Escape') {
      if (store.tool.name !== 'select') setTool({ name: 'select' });
      else {
        modeSet().clear();
        store.pivot = null;
        select(null);
      }
      this.onStatus('');
    } else if (e.key === 'Enter' && store.tool.name === 'draw') {
      this.finishDraw();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelected(this.onStatus);
    }
  }
}

// ------------------------------------------------------------ selecting / deleting (also used by the panels)

/**
 * A point was just created (cave chamber): it becomes the selection instead of whatever was
 * selected before (in object mode its object stays selected), and the active part for the panel.
 */
function selectNewPoint(kind, id, list, index) {
  const set = modeSet();
  set.clear();
  // its object must be selected (vertex / edge mode edit only selected objects)
  if (store.selMode !== 'object' && !editableIds().has(id)) store.selObjects.add(objectKey(kind, id));
  if (store.selMode === 'vertex') set.add(pointKey(kind, id, list, index));
  else if (store.selMode === 'object') set.add(objectKey(kind, id));
  store.pivot = null;
  select({ kind, id, part: { type: /** @type {any} */ (partTypeOf(list)), index } });
}

/** Children of a deleted object keep their place but lose the parent. */
function unparent(id) {
  for (const { o } of allObjects()) if (o.parent === id) delete o.parent;
}

/** Make one whole object the selection (in the current mode's terms) and the active object. */
export function selectWhole(kind, id) {
  const o = listOf(kind).find((x) => x.id === id);
  if (!o) return;
  const set = modeSet();
  set.clear();
  // it becomes the selected object, also in vertex / edge mode (they edit only the selected objects)
  store.selObjects.clear();
  store.selObjects.add(objectKey(kind, id));
  if (store.selMode === 'vertex') for (const p of pointsOf(kind, o)) !CHILD_LISTS.has(p.list) && set.add(p.key);
  else if (store.selMode === 'edge') for (const e of edgesOf(kind, o)) set.add(e.key);
  pruneSelection();
  store.pivot = null;
  select({ kind, id });
}

/**
 * Height points that follow their area's corners during a vertex / edge transform.
 * When some corners of an area are dragged but its height points are not, each height point is stored as
 * "mean value coordinates" of the corners (one weight per corner, see engine/math/polygon.js) at the start of the
 * drag; every update puts it at the same weighted mix of the corners' new positions. So a point keeps its place
 * relative to the shape: near a moved corner it follows that corner, far away it barely moves.
 * Height points that are themselves part of the drag (selected) are moved by the drag as before.
 * @param {string[]} keys  point keys being transformed
 */
function heightFollowers(keys) {
  const set = new Set(keys);
  const out = [];
  for (const area of listOf('area')) {
    if (!area.polygon.some((_, i) => set.has(pointKey('area', area.id, 'polygon', i)))) continue;
    const points = [];
    area.heights.forEach(([x, z], index) => {
      if (!set.has(pointKey('area', area.id, 'heights', index))) points.push({ index, w: meanValueCoordinates(x, z, area.polygon) });
    });
    if (points.length) out.push({ area, points });
  }
  return out;
}

/** Selected vertices that can be sharp corners: area outline and line points. */
function sharpKeys() {
  return [...store.selVertices].filter((k) => {
    const { list } = parseKey(k);
    return list === 'polygon' || list === 'points';
  });
}

/** { count, all, some }: how many selected outline points there are and whether all / some are sharp. */
export function sharpState() {
  const keys = sharpKeys();
  const flags = keys.map((k) => {
    const { kind, id, list, index } = parseKey(k);
    const p = listOf(kind).find((o) => o.id === id)?.[list]?.[index];
    return p?.[2] === 1;
  });
  return { count: keys.length, all: flags.length > 0 && flags.every(Boolean), some: flags.some(Boolean) };
}

/**
 * Sharp corner <-> smooth curve for the selected outline points (engine/math/curve.js: sharp = [x, z, 1]).
 * If any of them is smooth, all become sharp; if all are sharp, all become smooth. One undo step.
 * @param {boolean} [force]  set to this instead of toggling
 * @returns {number} points changed
 */
export function toggleSharp(force) {
  const keys = sharpKeys();
  if (!keys.length) return 0;
  const sharp = force ?? !sharpState().all;
  edit(() => {
    for (const k of keys) {
      const { kind, id, list, index } = parseKey(k);
      const arr = listOf(kind).find((o) => o.id === id)?.[list];
      if (!arr?.[index]) continue;
      arr[index] = sharp ? [arr[index][0], arr[index][1], 1] : [arr[index][0], arr[index][1]];
    }
  });
  return keys.length;
}

const MIN_POINTS = { polygon: 3, points: 2, heights: 1, nodes: 1 };

/** Delete key: selected objects (object mode), points (vertex mode) or tunnels (edge mode). */
export function deleteSelected(onStatus) {
  const mode = store.selMode;
  if (mode === 'object' && store.selObjects.size) {
    const all = [...store.selObjects];
    const heights = all.filter(isChildPointKey);
    const keys = all.filter((k) => !isChildPointKey(k));
    edit(() => {
      // height points: highest index first per area, keep at least one
      const byArea = new Map();
      for (const k of heights) {
        const p = parseKey(k);
        if (!byArea.has(p.id)) byArea.set(p.id, []);
        byArea.get(p.id).push(p.index);
      }
      for (const [id, idx] of byArea) {
        const a = listOf('area').find((o) => o.id === id);
        if (!a) continue;
        for (const i of idx.sort((x, y) => y - x)) if (a.heights.length > 1) a.heights.splice(i, 1);
      }
      for (const k of keys) {
        const { kind, id } = parseKey(k);
        const list = listOf(kind);
        const i = list.findIndex((o) => o.id === id);
        if (i >= 0) list.splice(i, 1);
        unparent(id);
      }
    });
    store.selObjects.clear();
    select(null);
    onStatus(`Deleted ${keys.length} object(s)${heights.length ? ` and ${heights.length} height point(s) (an area keeps at least one)` : ''}. Ctrl+Z brings them back.`);
    return;
  }
  if (mode === 'vertex' && store.selVertices.size) {
    // group by object + list, delete from the highest index down so the others don't shift
    const groups = new Map();
    for (const k of store.selVertices) {
      const p = parseKey(k);
      const g = `${p.kind}/${p.id}/${p.list}`;
      if (!groups.has(g)) groups.set(g, { ...p, indices: [] });
      groups.get(g).indices.push(p.index);
    }
    let removed = 0;
    const skipped = [];
    edit(() => {
      for (const g of groups.values()) {
        const o = listOf(g.kind).find((x) => x.id === g.id);
        if (!o) continue;
        const via = g.list.startsWith('via.');
        const arr = via ? o.tunnels[Number(g.list.slice(4))].via : partArray(o, partTypeOf(g.list));
        const keep = via ? 0 : MIN_POINTS[g.list];
        const canRemove = Math.max(0, arr.length - keep);
        const indices = g.indices.sort((a, b) => b - a);
        if (indices.length > canRemove) skipped.push(`${g.id} ${g.list}`);
        for (const i of indices.slice(0, canRemove)) {
          const [gone] = arr.splice(i, 1);
          removed++;
          if (g.list === 'nodes') {
            o.tunnels = (o.tunnels ?? []).filter((t) => t.from !== gone.id && t.to !== gone.id);
          }
        }
      }
    });
    store.selVertices.clear();
    store.pivot = null;
    select(store.selection ? { kind: store.selection.kind, id: store.selection.id } : null);
    onStatus(`Deleted ${removed} point(s).${skipped.length ? ` Kept the minimum number of points in: ${skipped.join(', ')}.` : ''}`);
    return;
  }
  if (mode === 'edge' && store.selEdges.size) {
    const tunnels = [...store.selEdges].filter((k) => k.split('/')[2] === 'tunnel');
    if (!tunnels.length) {
      onStatus('Edges of areas and paths are deleted by deleting their points: switch to vertex mode (3).');
      return;
    }
    edit(() => {
      const byCave = new Map();
      for (const k of tunnels) {
        const [, id, , ti] = k.split('/');
        if (!byCave.has(id)) byCave.set(id, []);
        byCave.get(id).push(Number(ti));
      }
      for (const [id, list] of byCave) {
        const c = listOf('cave').find((x) => x.id === id);
        for (const ti of list.sort((a, b) => b - a)) c?.tunnels?.splice(ti, 1);
      }
    });
    store.selEdges.clear();
    onStatus(`Deleted ${tunnels.length} tunnel(s).`);
    return;
  }
  deleteActive(onStatus);
}

/** Delete the active object's selected part, or the active object itself (properties panel button). */
export function deleteActive(onStatus, { whole = false } = {}) {
  const sel = store.selection;
  const obj = selected();
  if (!sel || !obj) return;
  if (sel.part && !whole) {
    const arr = partArray(obj, sel.part.type);
    const min = { vertex: sel.kind === 'line' ? 2 : 3, height: 1, node: 1 }[sel.part.type];
    if (arr.length <= min) {
      onStatus(`Can't delete: a ${sel.kind} needs at least ${min} ${sel.part.type === 'height' ? 'height point' : sel.part.type}(s).`);
      return;
    }
    edit(() => {
      const [removed] = arr.splice(sel.part.index, 1);
      if (sel.part.type === 'node') {
        obj.tunnels = (obj.tunnels ?? []).filter((t) => t.from !== removed.id && t.to !== removed.id);
      }
    });
    store.selVertices.clear();
    select({ kind: sel.kind, id: sel.id });
  } else {
    edit(() => {
      const list = listOf(sel.kind);
      list.splice(list.indexOf(obj), 1);
      unparent(obj.id);
    });
    select(null);
    onStatus(`Deleted ${sel.id}. Ctrl+Z brings it back.`);
  }
}

/**
 * Closest point on a polyline ([x, z] points) to (x, z).
 * @returns {{ x: number, z: number, d: number }}
 */
function projectOnPath(path, x, z) {
  let best = { x: path[0][0], z: path[0][1], d: Infinity };
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, az] = path[i];
    const [bx, bz] = path[i + 1];
    const l2 = (bx - ax) ** 2 + (bz - az) ** 2;
    const t = l2 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l2)) : 0;
    const px = ax + (bx - ax) * t;
    const pz = az + (bz - az) * t;
    const d = Math.hypot(px - x, pz - z);
    if (d < best.d) best = { x: px, z: pz, d };
  }
  return best;
}

/** Selected points that have a height the move tool's y arrow changes: cave chambers, area height points (only). */
function heightKeys() {
  const keys = transformKeys();
  const ok = keys.length > 0 && keys.every((k) => {
    const { kind, list } = parseKey(k);
    return (kind === 'cave' && list === 'nodes') || (kind === 'area' && list === 'heights');
  });
  return ok ? keys : [];
}

function getHeight(key) {
  const { kind, id, list, index } = parseKey(key);
  const o = listOf(kind).find((x) => x.id === id);
  return list === 'nodes' ? o.nodes[index].p[1] : o.heights[index][2];
}

function setHeight(key, h) {
  const { kind, id, list, index } = parseKey(key);
  const o = listOf(kind).find((x) => x.id === id);
  if (list === 'nodes') o.nodes[index].p[1] = h;
  else o.heights[index][2] = h;
}

/** The model variant a placed model uses for its footprint (a group: its first variant). */
function placedVariant(m) {
  return store.models.find((v) => v.id === m.model) ?? store.models.find((v) => (v.group ?? v.id) === m.model) ?? null;
}

/**
 * Placed model: model space -> map (x, z). yaw (degrees, 0 = north) is where the model's front (+z) faces; the
 * game turns it by yaw + 180 degrees (gen/scatter/placed.js).
 */
function placedToWorld(m, lx, lz) {
  const a = ((m.yaw ?? 0) * Math.PI) / 180 + Math.PI;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = m.scale ?? 1;
  return [m.p[0] + (c * lx - s * lz) * k, m.p[2] + (s * lx + c * lz) * k];
}

/** The 4 corners of a placed model's footprint on the map (a 2 m square when its model is not exported yet). */
export function modelFootprint(m) {
  const b = placedVariant(m)?.bounds ?? [-1, 0, -1, 1, 1, 1];
  return [[b[0], b[2]], [b[3], b[2]], [b[3], b[5]], [b[0], b[5]]].map(([x, z]) => placedToWorld(m, x, z));
}

/** Unit direction (map x, z) the model's front faces. */
function modelFront(m) {
  const a = ((m.yaw ?? 0) * Math.PI) / 180;
  return [Math.sin(a), -Math.cos(a)];
}
