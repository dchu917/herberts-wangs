import { esc, fmt1, teamChip, playerCell, by } from '../util.js';
import { loadSeasonStats, loadProjections } from '../data.js';

export default async function players(ctx) {
  const S = ctx.S, P = ctx.players;
  const projWeek = S.curWeek || (S.isCurrent && S.completed < S.lastWeek ? S.completed + 1 : null);
  const [ss, proj] = await Promise.all([loadSeasonStats(S), projWeek ? loadProjections(S, projWeek) : {}]);
  const owner = new Map();
  for (const t of S.teams) for (const p of t.players) owner.set(p, t);
  const ids = new Set([...Object.keys(ss).filter((k) => ss[k].pts > 0 || ss[k].gp > 0), ...owner.keys()]);
  const rows = [...ids].map((pid) => {
    const p = P[pid]; const s = ss[pid];
    if (!p || !['QB', 'RB', 'WR', 'TE'].includes(p.pos)) return null;
    return { pid, p, name: p.name, pos: p.pos, owner: owner.get(pid) || null, pts: s?.pts || 0, gp: s?.gp || 0, ppg: s?.ppg || 0, rank: s?.posRank || 999, proj: proj[pid]?.pts ?? null, age: p.age ?? 99 };
  }).filter(Boolean);

  const state = { pos: 'ALL', avail: 'all', q: '', key: 'pts', dir: -1 };
  const cols = [
    ['name', 'Player'], ['owner', 'Fantasy team'], ['age', 'Age'], ['gp', 'GP'], ['pts', 'Pts'], ['ppg', 'PPG'], ['rank', 'Pos rk'], ...(projWeek ? [['proj', `W${projWeek} proj`]] : []),
  ];
  const render = () => {
    let r = rows.filter((x) => (state.pos === 'ALL' || x.pos === state.pos) && (state.avail === 'all' || (state.avail === 'fa' ? !x.owner : !!x.owner)) && (!state.q || x.name.toLowerCase().includes(state.q) || (x.p.team || '').toLowerCase() === state.q));
    const keyf = { name: (x) => x.name, owner: (x) => x.owner?.name || 'zzz', rank: (x) => -x.rank, age: (x) => -x.age, proj: (x) => x.proj ?? -1 }[state.key] || ((x) => x[state.key]);
    r = r.sort(by(keyf, state.dir)).slice(0, 300);
    return `<table class="data"><thead><tr><th>#</th>${cols.map(([k, l]) => `<th class="${['name', 'owner'].includes(k) ? '' : 'num'}"><button data-sort="${k}" class="${k === state.key ? 'active' : ''}">${l}${k === state.key ? (state.dir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`).join('')}</tr></thead><tbody>${r.map((x, i) => `<tr><td class="muted">${i + 1}</td><td>${playerCell(x.p, { nick: x.owner?.nicks[x.pid] })}</td><td>${x.owner ? teamChip(x.owner, { size: 18 }) : '<span class="tag fa">FA</span>'}</td><td class="num">${x.p.age ?? '–'}</td><td class="num">${x.gp || '–'}</td><td class="num"><b>${fmt1(x.pts)}</b></td><td class="num">${x.gp ? fmt1(x.ppg) : '–'}</td><td class="num">${x.rank < 999 ? `${x.pos}${x.rank}` : '–'}</td>${projWeek ? `<td class="num">${x.proj != null ? fmt1(x.proj) : '–'}</td>` : ''}</tr>`).join('')}</tbody></table>${r.length === 300 ? '<p class="muted small">Showing top 300 — narrow with filters.</p>' : ''}`;
  };
  const html = `<div class="card-head"><h2>Players</h2><span class="muted">${S.season} fantasy points under this league's scoring</span></div>
  <div class="filters">
    <div class="seg" data-g="pos">${['ALL', 'QB', 'RB', 'WR', 'TE'].map((p) => `<button data-v="${p}" class="${p === 'ALL' ? 'active' : ''}">${p}</button>`).join('')}</div>
    <div class="seg" data-g="avail"><button data-v="all" class="active">All</button><button data-v="rostered">Rostered</button><button data-v="fa">Free agents</button></div>
    <input type="search" placeholder="Search player or NFL team…" aria-label="Search players">
  </div>
  <div class="card"><div class="table-wrap" id="ptable">${render()}</div></div>`;
  const mount = (root) => {
    const tbl = root.querySelector('#ptable');
    const rerender = () => { tbl.innerHTML = render(); };
    root.querySelectorAll('.seg[data-g]').forEach((seg) => seg.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      state[seg.dataset.g] = b.dataset.v; rerender();
    }));
    root.querySelector('input[type=search]').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); rerender(); });
    tbl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sort]'); if (!b) return;
      const k = b.dataset.sort; state.dir = state.key === k ? -state.dir : -1; state.key = k; rerender();
    });
  };
  return { html, mount };
}
