import { SLOT_ELIGIBILITY } from './config.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const fmt1 = (n) => fmt(n, 1);
export const pct = (p, d = 0) => {
  if (p == null) return '–';
  if (p > 0 && p < 0.005 && d === 0) return '<1%';
  if (p < 1 && p > 0.995 && d === 0) return '>99%';
  return `${(p * 100).toFixed(d)}%`;
};
export const signed = (n, d = 1) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(d);
export const sum = (a) => a.reduce((s, x) => s + (x || 0), 0);
export const mean = (a) => (a.length ? sum(a) / a.length : 0);
export const sd = (a) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1)); };
export const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
export const by = (f, dir = 1) => (a, b) => { const x = f(a), y = f(b); return x < y ? -dir : x > y ? dir : 0; };
export const groupBy = (arr, f) => arr.reduce((m, x) => { const k = f(x); (m[k] ||= []).push(x); return m; }, {});
export const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
export const timeAgo = (ts) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

// Fantasy points for a stat line under this league's scoring settings.
export function scorePoints(stats, scoring) {
  if (!stats) return 0;
  let p = 0;
  for (const k in scoring) { const v = stats[k]; if (v) p += v * scoring[k]; }
  return Math.round(p * 100) / 100;
}

// Best lineup for a set of {id, pos, fpos, value}. Slot eligibility sets here are
// nested (QB ⊂ SUPER_FLEX, RB ⊂ FLEX ⊂ SUPER_FLEX ...), so filling the most
// restrictive slots first with the best eligible player is optimal.
export function optimalLineup(slots, players) {
  const starters = slots.filter((s) => SLOT_ELIGIBILITY[s]);
  const order = starters.map((s, i) => ({ s, i })).sort((a, b) => SLOT_ELIGIBILITY[a.s].length - SLOT_ELIGIBILITY[b.s].length);
  const pool = [...players].sort((a, b) => b.value - a.value);
  const used = new Set();
  const out = new Array(starters.length).fill(null);
  for (const { s, i } of order) {
    const elig = SLOT_ELIGIBILITY[s];
    const pick = pool.find((p) => !used.has(p.id) && (p.fpos || [p.pos]).some((x) => elig.includes(x)));
    if (pick) { used.add(pick.id); out[i] = { slot: s, ...pick }; } else out[i] = { slot: s, id: null, value: 0 };
  }
  return { lineup: out, total: sum(out.map((x) => x.value)) };
}

export const avatarUrl = (team) => team?.avatar || null;
export const headshot = (pid) => (/^\d+$/.test(pid) ? `https://sleepercdn.com/content/nfl/players/thumb/${pid}.jpg` : `https://sleepercdn.com/images/team_logos/nfl/${String(pid).toLowerCase()}.png`);
export const slotLabel = (s) => ({ SUPER_FLEX: 'SF', FLEX: 'FLX', WRRB_FLEX: 'W/R', REC_FLEX: 'W/T', BN: 'BN' }[s] || s);

export function teamChip(team, { link = true, size = 22, sub = '' } = {}) {
  if (!team) return '<span class="muted">—</span>';
  const img = team.avatar
    ? `<img class="av" src="${esc(team.avatar)}" width="${size}" height="${size}" alt="" loading="lazy">`
    : `<span class="av av-fallback" style="width:${size}px;height:${size}px">${esc(team.name[0] || '?')}</span>`;
  const inner = `${img}<span class="chip-text"><span class="chip-name">${esc(team.name)}</span>${sub ? `<span class="chip-sub">${sub}</span>` : ''}</span>`;
  return link ? `<a class="chip" href="#/team/${team.rid}">${inner}</a>` : `<span class="chip">${inner}</span>`;
}

export function posBadge(pos) { return `<span class="pos pos-${esc(pos || 'NA')}">${esc(pos || '?')}</span>`; }

export function playerCell(p, { nick, sub } = {}) {
  if (!p) return '<span class="muted">Empty</span>';
  const inj = p.inj ? ` <span class="inj" title="${esc(p.inj)}">${esc(p.inj === 'Questionable' ? 'Q' : p.inj === 'Doubtful' ? 'D' : p.inj === 'Out' ? 'O' : p.inj)}</span>` : '';
  return `<button class="player" data-player="${esc(p.id)}"><img class="hs" src="${headshot(p.id)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span class="player-text"><span class="player-name">${esc(p.name)}${inj}</span><span class="player-sub">${posBadge(p.pos)} ${esc(p.team || 'FA')}${sub ? ` · ${sub}` : ''}${nick ? ` · <i>“${esc(nick)}”</i>` : ''}</span></span></button>`;
}

export function wl(r) {
  const cls = r === 'W' ? 'res-w' : r === 'L' ? 'res-l' : 'res-t';
  return `<span class="res ${cls}">${r}</span>`;
}

// Sortable table helper: columns [{key,label,num,render,sort,title}], rows array.
let tableSeq = 0;
export function sortableTable(cols, rows, { initial, cls = '', rowAttr } = {}) {
  const id = `t${++tableSeq}`;
  const state = { key: initial?.key ?? cols[0].key, dir: initial?.dir ?? -1 };
  const render = () => {
    const col = cols.find((c) => c.key === state.key);
    const sorted = col ? [...rows].sort(by((r) => (col.sort ? col.sort(r) : r[col.key]), state.dir)) : rows;
    const head = cols.map((c) => `<th class="${c.num ? 'num' : ''} ${c.cls || ''}" ${c.title ? `title="${esc(c.title)}"` : ''}><button data-sort="${c.key}" class="${c.key === state.key ? 'active' : ''}">${esc(c.label)}${c.key === state.key ? (state.dir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`).join('');
    const body = sorted.map((r, i) => `<tr ${rowAttr ? rowAttr(r) : ''}>${cols.map((c) => `<td class="${c.num ? 'num' : ''} ${c.cls || ''}">${c.render ? c.render(r, i) : esc(r[c.key])}</td>`).join('')}</tr>`).join('');
    return `<table class="data ${cls}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  };
  const html = `<div class="table-wrap" id="${id}">${render()}</div>`;
  const mount = () => {
    const root = document.getElementById(id);
    if (!root) return;
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sort]');
      if (!b) return;
      const k = b.dataset.sort;
      state.dir = state.key === k ? -state.dir : -1;
      state.key = k;
      root.innerHTML = render();
    });
  };
  return { html, mount };
}

// Seeded PRNG + normal draws for the Monte Carlo engine.
export function rng(seed = 12345) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let spare = null;
  const normal = () => {
    if (spare != null) { const v = spare; spare = null; return v; }
    let a, b, r;
    do { a = u() * 2 - 1; b = u() * 2 - 1; r = a * a + b * b; } while (r >= 1 || r === 0);
    const m = Math.sqrt(-2 * Math.log(r) / r);
    spare = b * m; return a * m;
  };
  return { u, normal };
}

// Chance team a outscores team b. Uses the simulated scores (same simulated
// NFL games for both teams) when the week has been simulated, else a normal approximation.
export function winProb(a, b) {
  if (!a || !b) return null;
  if (a.score && b.score && a.score.length === b.score.length && a.score.length) {
    let w = 0; const n = a.score.length;
    for (let i = 0; i < n; i++) { const x = a.score[i], y = b.score[i]; if (x > y) w += 1; else if (x === y) w += 0.5; }
    return w / n;
  }
  return normCdf((a.mean - b.mean) / Math.sqrt(a.sd ** 2 + b.sd ** 2 || 1));
}

// Normal CDF (Abramowitz–Stegun) for quick win probabilities.
export function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
