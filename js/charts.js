// Small hand-rolled SVG charts. Every interactive mark carries data-tip (HTML),
// and one global tooltip follows the pointer.
import { esc, fmt1 } from './util.js';

export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];

let tipEl;
export function initTooltips() {
  tipEl = document.createElement('div');
  tipEl.className = 'tip';
  tipEl.setAttribute('role', 'tooltip');
  document.body.appendChild(tipEl);
  const show = (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) { tipEl.style.opacity = 0; document.querySelectorAll('.hovering').forEach((x) => x.classList.remove('hovering')); return; }
    tipEl.innerHTML = t.dataset.tip;
    tipEl.style.opacity = 1;
    const r = tipEl.getBoundingClientRect();
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
    tipEl.style.transform = `translate(${x}px, ${y}px)`;
    document.querySelectorAll('.hovering').forEach((x2) => x2 !== t && x2.classList.remove('hovering'));
    t.classList.add('hovering');
  };
  document.addEventListener('pointermove', show);
  document.addEventListener('pointerleave', () => { tipEl.style.opacity = 0; });
  document.addEventListener('scroll', () => { tipEl.style.opacity = 0; }, true);
}

const niceTicks = (lo, hi, n = 5) => {
  const span = hi - lo || 1;
  const step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
};

/** Line chart with a per-x hover band. series: [{name, color, values:[{x,y}] , dash}] */
export function lineChart({ series, xs, xLabel = (x) => x, yFmt = fmt1, height = 240, yMin, tipTitle = (x) => `Week ${x}` }) {
  const W = 720, H = height, m = { l: 44, r: 16, t: 12, b: 28 };
  const all = series.flatMap((s) => s.values.map((v) => v.y)).filter((v) => v != null);
  if (!all.length) return '<p class="muted">No data yet.</p>';
  let lo = yMin ?? Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo) * 0.08 || 5; lo = yMin ?? lo - pad; hi += pad;
  const ticks = niceTicks(lo, hi, 4);
  lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
  const X = (i) => m.l + (xs.length === 1 ? (W - m.l - m.r) / 2 : (i * (W - m.l - m.r)) / (xs.length - 1));
  const Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  const grid = ticks.map((t) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${yFmt(t).replace(/\.0$/, '')}</text>`).join('');
  const xt = xs.map((x, i) => (xs.length > 12 && i % 2 ? '' : `<text class="axis" x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(xLabel(x))}</text>`)).join('');
  const lines = series.map((s) => {
    const pts = xs.map((x, i) => { const v = s.values.find((q) => q.x === x); return v && v.y != null ? [X(i), Y(v.y)] : null; });
    const segs = []; let cur = [];
    pts.forEach((p) => { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } });
    if (cur.length) segs.push(cur);
    const path = segs.map((sg) => 'M' + sg.map((p) => p.map((n) => n.toFixed(1)).join(',')).join('L')).join('');
    const dots = s.dots === false ? '' : pts.filter(Boolean).map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`).join('');
    return `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="2" ${s.dash ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
  }).join('');
  const bw = xs.length > 1 ? (W - m.l - m.r) / (xs.length - 1) : W - m.l - m.r;
  const bands = xs.map((x, i) => {
    const rows = series.map((s) => { const v = s.values.find((q) => q.x === x); return v && v.y != null ? `<div class="tip-row"><span class="sw" style="background:${s.color}"></span>${esc(s.name)}<b>${v.label ?? yFmt(v.y)}</b></div>` : ''; }).join('');
    return `<rect class="band" x="${X(i) - bw / 2}" y="${m.t}" width="${bw}" height="${H - m.t - m.b}" data-tip="${esc(`<div class="tip-title">${esc(tipTitle(x))}</div>${rows}`)}"/>`;
  }).join('');
  const legend = series.length > 1 ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}${s.dash ? ';height:2px' : ''}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `${legend}<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img">${grid}${xt}${lines}${bands}</svg>`;
}

/** Horizontal bars. rows: [{label (html), value, tip, color, text}] */
export function barList(rows, { max, fmtV = fmt1, color = 'var(--s1)', min = 0 } = {}) {
  const hi = max ?? Math.max(...rows.map((r) => r.value), 0);
  const lo = Math.min(min, ...rows.map((r) => r.value));
  const span = hi - lo || 1;
  const base = Math.max(lo, Math.min(0, hi)); // 0 when values straddle zero, else the axis minimum
  const zero = ((base - lo) / span) * 100;
  return `<div class="bars">${rows.map((r) => {
    const v = r.value;
    const left = v >= base ? zero : ((v - lo) / span) * 100;
    const width = (Math.abs(v - base) / span) * 100;
    return `<div class="bar-row" data-tip="${esc(r.tip || `${r.labelText || ''} ${fmtV(v)}`)}"><div class="bar-label">${r.label}</div><div class="bar-track">${lo < 0 ? `<span class="bar-zero" style="left:${zero}%"></span>` : ''}<span class="bar-fill ${v < base ? 'neg' : ''}" style="left:${left}%;width:${Math.max(width, 0.4)}%;background:${r.color || color}"></span></div><div class="bar-val">${r.text ?? fmtV(v)}</div></div>`;
  }).join('')}</div>`;
}

// Sequential blue ramp (dark-mode steps), light→dark meaning low→high on a dark surface we invert:
// darkest = low (recedes into surface), brightest = high.
const SEQ = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7'];
export function seqColor(t) {
  if (t == null || Number.isNaN(t)) return 'transparent';
  const k = Math.max(0, Math.min(SEQ.length - 1, Math.round(t * (SEQ.length - 1))));
  return SEQ[k];
}
export const seqText = (t) => (t > 0.62 ? '#0b1220' : '#eef3fb');

// Diverging (red ← gray → blue) for signed values in [-1, 1].
const NEG = ['#eb6263', '#c25455', '#8f4546', '#5c3a3b'], POS = ['#2f4a6e', '#2a5f9e', '#2f78cc', '#338ced'];
export function divColor(t) {
  if (t == null) return 'transparent';
  if (Math.abs(t) < 0.08) return '#383838';
  const a = Math.min(3, Math.floor(Math.abs(t) * 4));
  return t > 0 ? POS[a] : NEG[3 - a];
}

/** Scatter with diagonal reference. points: [{x,y,label,tip}] */
export function scatter({ points, xLabel, yLabel, diagonal = true, labelTop = 4 }) {
  const W = 460, H = 330, m = { l: 44, r: 16, t: 16, b: 40 };
  const xsV = points.map((p) => p.x), ysV = points.map((p) => p.y);
  let lo = Math.min(...xsV, ...ysV), hi = Math.max(...xsV, ...ysV);
  const pad = (hi - lo) * 0.1 || 1; lo -= pad; hi += pad;
  const ticks = niceTicks(lo, hi, 5);
  const X = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  const grid = ticks.map((t) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${t}</text><text class="axis" x="${X(t)}" y="${H - 22}" text-anchor="middle">${t}</text>`).join('');
  const diag = diagonal ? `<line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--text-3)" stroke-dasharray="4 4"/><text class="axis" x="${X(hi) - 4}" y="${Y(hi) + 14}" text-anchor="end">luck-neutral</text>` : '';
  const ranked = [...points].sort((a, b) => Math.abs(b.y - b.x) - Math.abs(a.y - a.x)).slice(0, labelTop).map((p) => p.label);
  const marks = points.map((p) => `<g data-tip="${esc(p.tip)}"><circle cx="${X(p.x)}" cy="${Y(p.y)}" r="12" fill="transparent"/><circle cx="${X(p.x)}" cy="${Y(p.y)}" r="5" fill="var(--s1)" stroke="var(--surface)" stroke-width="2"/>${ranked.includes(p.label) ? `<text class="pt-label" x="${X(p.x) + 9}" y="${Y(p.y) - 7}">${esc(p.label)}</text>` : ''}</g>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${grid}${diag}<text class="axis" x="${(W + m.l) / 2}" y="${H - 4}" text-anchor="middle">${esc(xLabel)}</text><text class="axis" transform="translate(12 ${(H - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(yLabel)}</text>${marks}</svg>`;
}

/** Inline probability bar for tables (single value, 0..1). */
export const probBar = (p, color = 'var(--s1)') => `<span class="pbar"><span style="width:${Math.max(0, Math.min(1, p)) * 100}%;background:${color}"></span></span>`;
