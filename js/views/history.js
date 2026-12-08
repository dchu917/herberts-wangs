import { esc, fmt, fmt1, pct, teamChip, by, sortableTable } from '../util.js';
import { loadSeason } from '../data.js';
import { computeSeason } from '../analytics.js';

export default async function history(ctx) {
  const seasons = await Promise.all(ctx.seasons.map((s) => loadSeason(s.id)));
  const cur = ctx.seasons[0] && seasons[0];
  // Identify owners across seasons by Sleeper user id; label with their latest team.
  const owners = new Map();
  for (const S of seasons) for (const t of S.teams) if (t.ownerId && !owners.has(t.ownerId)) owners.set(t.ownerId, { ...t, rid: (cur.teams.find((x) => x.ownerId === t.ownerId) || {}).rid ?? null });
  const chip = (oid, size = 20) => { const o = owners.get(oid); return o ? (o.rid ? teamChip(o, { size }) : teamChip(o, { size, link: false })) : '<span class="muted">—</span>'; };
  const ownerOfRid = (S, rid) => S.teamById.get(rid)?.ownerId;

  const all = {}; // ownerId -> agg
  const agg = (oid) => (all[oid] ||= { oid, seasons: 0, w: 0, l: 0, t: 0, pf: 0, pa: 0, titles: 0, finals: 0, playoffs: 0, best: Infinity, games: 0 });
  const h2h = {}; // a -> b -> {w,l}
  const book = { high: [], low: [], blow: [] };
  const seasonCards = [];

  for (const S of seasons) {
    const A = computeSeason(S, ctx.players);
    const done = S.complete;
    const champM = S.winners.find((m) => m.p === 1 && m.w);
    const champ = champM ? ownerOfRid(S, champM.w) : null;
    const runner = champM ? ownerOfRid(S, champM.l) : null;
    for (const t of S.teams) {
      const a = agg(t.ownerId);
      a.seasons++; a.w += t.wins; a.l += t.losses; a.t += t.ties; a.pf += t.fpts; a.pa += t.fpa; a.games += A.T[t.rid]?.games || 0;
      if (done || S.completed >= S.regEnd) { if (t.rank <= S.nPlayoff) a.playoffs++; a.best = Math.min(a.best, t.rank); }
    }
    if (champ) { agg(champ).titles++; agg(champ).finals++; }
    if (runner) agg(runner).finals++;
    for (const g of A.records) {
      const oa = ownerOfRid(S, g.a), ob = ownerOfRid(S, g.b);
      const x = ((h2h[oa] ||= {})[ob] ||= { w: 0, l: 0, t: 0 }), y = ((h2h[ob] ||= {})[oa] ||= { w: 0, l: 0, t: 0 });
      if (g.pa > g.pb) { x.w++; y.l++; } else if (g.pb > g.pa) { x.l++; y.w++; } else { x.t++; y.t++; }
      book.high.push({ oid: oa, s: g.pa, season: S.season, week: g.week }, { oid: ob, s: g.pb, season: S.season, week: g.week });
      book.blow.push({ w: g.pa > g.pb ? oa : ob, l: g.pa > g.pb ? ob : oa, m: g.margin, season: S.season, week: g.week, ws: Math.max(g.pa, g.pb), ls: Math.min(g.pa, g.pb) });
    }
    const top = [...S.teams].sort((a, b) => b.fpts - a.fpts)[0];
    seasonCards.push(`<div class="card season-card"><div class="card-head"><h2>${S.season}</h2><span class="tag ${done ? '' : 'live'}">${done ? 'Final' : 'In progress'}</span></div>
      <dl>
        <dt>🏆 Champion</dt><dd>${champ ? chip(champ) : '<span class="muted">TBD</span>'}</dd>
        <dt>Runner-up</dt><dd>${runner ? chip(runner) : '<span class="muted">TBD</span>'}</dd>
        <dt>Regular-season #1</dt><dd>${chip(S.standings[0].ownerId)} <span class="muted">${S.standings[0].wins}–${S.standings[0].losses}</span></dd>
        <dt>Most points</dt><dd>${chip(top.ownerId)} <span class="muted">${fmt(top.fpts)}</span></dd>
        <dt>Last place</dt><dd>${chip(S.standings[S.standings.length - 1].ownerId)}</dd>
      </dl>
      <button class="link-btn" data-season="${S.id}">View ${S.season} season →</button></div>`);
  }

  const rows = Object.values(all).map((a) => ({ ...a, pct: (a.w + a.t / 2) / Math.max(1, a.w + a.l + a.t), ppg: a.games ? a.pf / a.games : 0 }));
  const table = sortableTable([
    { key: 'name', label: 'Manager', sort: (r) => owners.get(r.oid)?.name || '', render: (r) => `${chip(r.oid)}<span class="muted small"> @${esc(owners.get(r.oid)?.handle || '')}</span>` },
    { key: 'seasons', label: 'Seasons', num: true },
    { key: 'titles', label: 'Titles', num: true, render: (r) => (r.titles ? `${'🏆'.repeat(r.titles)}` : '–') },
    { key: 'finals', label: 'Finals', num: true },
    { key: 'playoffs', label: 'Playoffs', num: true },
    { key: 'pct', label: 'Record', num: true, render: (r) => `${r.w}–${r.l}${r.t ? `–${r.t}` : ''} <span class="muted">${pct(r.pct)}</span>` },
    { key: 'pf', label: 'PF', num: true, render: (r) => fmt(r.pf, 0) },
    { key: 'ppg', label: 'PPG', num: true, render: (r) => fmt1(r.ppg) },
    { key: 'best', label: 'Best finish', num: true, sort: (r) => -r.best, render: (r) => (r.best < Infinity ? `#${r.best}` : '–') },
  ], rows, { initial: { key: 'titles', dir: -1 } });

  // H2H matrix (all-time, head-to-head games incl. playoffs)
  const ids = rows.sort(by((r) => r.pct, -1)).map((r) => r.oid);
  const matrix = `<div class="table-wrap"><table class="data heat h2h"><thead><tr><th></th>${ids.map((o) => `<th class="rot"><span>${esc(owners.get(o)?.name || '')}</span></th>`).join('')}</tr></thead><tbody>${ids.map((a) => `<tr><td>${chip(a, 18)}</td>${ids.map((b) => {
    if (a === b) return '<td class="hc self"></td>';
    const r = h2h[a]?.[b];
    if (!r) return '<td class="hc muted">–</td>';
    const n = r.w + r.l + r.t, p = (r.w + r.t / 2) / n;
    const bg = p > 0.5 ? (p >= 0.75 ? '#2f78cc' : '#2a5f9e') : p < 0.5 ? (p <= 0.25 ? '#c25455' : '#8f4546') : '#383838';
    return `<td class="hc" style="background:${bg}" data-tip="${esc(`${esc(owners.get(a)?.name)} vs ${esc(owners.get(b)?.name)}: <b>${r.w}–${r.l}${r.t ? `–${r.t}` : ''}</b>`)}">${r.w}–${r.l}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div><p class="muted small">Row team's regular-season head-to-head record against each column team, all seasons (median games excluded). Blue = winning record.</p>`;

  const hi = book.high.sort(by((x) => x.s, -1)), lo = [...book.high].filter((x) => x.s > 0).sort(by((x) => x.s, 1)), bl = book.blow.sort(by((x) => x.m, -1));
  const li = (arr, f) => `<ol class="recs">${arr.slice(0, 5).map(f).join('')}</ol>`;
  const recordBook = `<div class="grid-3">
    <div class="card"><h3>Highest scores ever</h3>${li(hi, (x) => `<li>${chip(x.oid, 18)}<b>${fmt(x.s)}</b><span class="muted">${x.season} W${x.week}</span></li>`)}</div>
    <div class="card"><h3>Lowest scores ever</h3>${li(lo, (x) => `<li>${chip(x.oid, 18)}<b>${fmt(x.s)}</b><span class="muted">${x.season} W${x.week}</span></li>`)}</div>
    <div class="card"><h3>Biggest blowouts ever</h3>${li(bl, (x) => `<li>${chip(x.w, 18)}<span class="muted">over ${esc(owners.get(x.l)?.name || '')}</span><b>+${fmt1(x.m)}</b><span class="muted">${x.season} W${x.week}</span></li>`)}</div>
  </div>`;

  return {
    html: `<div class="card-head"><h2>League history</h2><span class="muted">${seasons.length} seasons on Sleeper · ${seasons.map((s) => s.season).reverse().join(', ')}</span></div>
    <div class="season-grid">${seasonCards.join('')}</div>
    <div class="card"><h2>All-time standings</h2><p class="muted small">Grouped by Sleeper account; names are each manager's latest team name. Records include median games.</p>${table.html}</div>
    ${recordBook}
    <div class="card"><h2>All-time head-to-head</h2>${matrix}</div>`,
    mount: (root) => {
      table.mount();
      root.querySelectorAll('[data-season]').forEach((b) => b.addEventListener('click', () => {
        const sel = document.querySelector('#season-select');
        sel.value = b.dataset.season; sel.dispatchEvent(new Event('change'));
        location.hash = '#/standings';
      }));
    },
  };
}
