// Donut chart + legend for the profiler: where a frame's time goes. SVG, no library.
// Slice colors: a validated categorical palette (dark steps), in fixed order; names and numbers stay in the
// text colors, the color swatch carries the identity. Hovering a slice highlights its legend row.

export const PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

const SVG = 'http://www.w3.org/2000/svg';
const fmt = (ms) => (ms >= 10 ? ms.toFixed(1) : ms.toFixed(2));

/**
 * @param {HTMLElement} host
 * @param {{ name: string, ms: number, tag?: string }[]} slices  in a fixed order (colors follow it)
 * @param {{ value: string, label: string }} center  the big number in the middle
 */
export function donut(host, slices, center) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.ms), 0);
  const wrap = document.createElement('div');
  wrap.className = 'donut';
  const size = 148;
  const r = 60;
  const width = 18;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));

  const legend = document.createElement('div');
  legend.className = 'donut-legend';
  const rows = [];
  const gaps = []; // drawn after all slices, so no slice covers them
  let angle = -Math.PI / 2;
  slices.forEach((s, i) => {
    const color = PALETTE[i % PALETTE.length];
    const share = total > 0 ? Math.max(0, s.ms) / total : 0;
    const row = document.createElement('div');
    row.className = 'donut-row';
    row.innerHTML = `<i style="background:${color}"></i><span class="donut-name">${s.name}${s.tag ? ` <small>${s.tag}</small>` : ''}</span><b>${fmt(s.ms)} ms</b><span class="donut-pct">${Math.round(share * 100)}%</span>`;
    legend.append(row);
    rows.push(row);
    if (share <= 0) return;
    const a0 = angle;
    const a1 = angle + share * Math.PI * 2;
    angle = a1;
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', arc(size / 2, size / 2, r, a0, Math.min(a1, a0 + Math.PI * 2 - 1e-4)));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(width));
    const title = document.createElementNS(SVG, 'title');
    title.textContent = `${s.name}: ${fmt(s.ms)} ms (${Math.round(share * 100)}%)`;
    path.append(title);
    const hover = (on) => {
      row.classList.toggle('hover', on);
      path.setAttribute('stroke-width', String(on ? width + 6 : width));
    };
    path.addEventListener('mouseenter', () => hover(true));
    path.addEventListener('mouseleave', () => hover(false));
    row.addEventListener('mouseenter', () => hover(true));
    row.addEventListener('mouseleave', () => hover(false));
    svg.append(path);
    // 2 px gap between slices, in the panel color
    const gap = document.createElementNS(SVG, 'line');
    const [x0, y0] = [size / 2 + (r - width) * Math.cos(a0), size / 2 + (r - width) * Math.sin(a0)];
    const [x1, y1] = [size / 2 + (r + width) * Math.cos(a0), size / 2 + (r + width) * Math.sin(a0)];
    gap.setAttribute('x1', String(x0));
    gap.setAttribute('y1', String(y0));
    gap.setAttribute('x2', String(x1));
    gap.setAttribute('y2', String(y1));
    gap.setAttribute('class', 'donut-gap');
    gaps.push(gap);
  });
  if (slices.filter((s) => s.ms > 0).length > 1) svg.append(...gaps);
  const text = (y, cls, value) => {
    const t = document.createElementNS(SVG, 'text');
    t.setAttribute('x', String(size / 2));
    t.setAttribute('y', String(y));
    t.setAttribute('class', cls);
    t.textContent = value;
    svg.append(t);
  };
  text(size / 2 + 2, 'donut-value', center.value);
  text(size / 2 + 20, 'donut-label', center.label);
  wrap.append(svg, legend);
  host.append(wrap);
}

function arc(cx, cy, r, a0, a1) {
  const p = (a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  return `M ${p(a0)} A ${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`;
}
