import { esc, fmt1, teamChip, playerCell, timeAgo, by } from '../util.js';
import { barList } from '../charts.js';
import { loadTransactions } from '../data.js';

// Points a player put up in a team's starting lineup from `fromWeek` onward.
export function startedSince(S, rid, pid, fromWeek) {
  let s = 0, total = 0;
  for (let w = Math.max(1, fromWeek); w <= S.completed; w++) {
    const row = (S.matchups[w] || []).find((r) => r.roster_id === rid);
    if (!row) continue;
    const i = (row.starters || []).indexOf(pid);
    if (i >= 0) s += row.starters_points?.[i] || 0;
    if ((row.players || []).includes(pid)) total += row.players_points?.[pid] || 0;
  }
  return { started: s, total };
}

const pickLabel = (ctx, p) => {
  const orig = ctx.team(p.roster_id);
  return `<span class="pick-chip r${p.round}">${p.season} R${p.round}</span> <span class="muted">${orig ? `(${esc(orig.name)})` : ''}</span>`;
};

export function txCard(ctx, tx) {
  const S = ctx.S, P = ctx.players;
  const when = new Date(tx.status_updated || tx.created);
  const typeLabel = { trade: 'Trade', waiver: 'Waiver', free_agent: 'Free agent', commissioner: 'Commissioner' }[tx.type] || tx.type;
  const adds = tx.adds || {}, drops = tx.drops || {};
  const wk = tx.leg;
  const statsLine = (rid, pid) => {
    if (!S.completed || wk > S.completed) return '';
    const s = startedSince(S, rid, pid, wk);
    return s.total || s.started ? `${fmt1(s.started)} started pts since` : '';
  };
  let body;
  if (tx.type === 'trade') {
    body = `<div class="trade">${(tx.roster_ids || []).map((rid) => {
      const gets = Object.entries(adds).filter(([, r]) => r === rid).map(([pid]) => `<li>${playerCell(P[pid] || { id: pid, name: pid }, { sub: statsLine(rid, pid) })}</li>`);
      const pk = (tx.draft_picks || []).filter((p) => p.owner_id === rid).map((p) => `<li>${pickLabel(ctx, p)}</li>`);
      const faab = (tx.waiver_budget || []).filter((b) => b.receiver === rid).map((b) => `<li><span class="pick-chip faab">$${b.amount} FAAB</span></li>`);
      return `<div class="trade-side">${teamChip(ctx.team(rid))}<div class="muted small">receives</div><ul>${[...gets, ...pk, ...faab].join('') || '<li class="muted">nothing</li>'}</ul></div>`;
    }).join('<div class="trade-arrow">⇄</div>')}</div>`;
  } else {
    const rid = tx.roster_ids?.[0];
    const a = Object.keys(adds).map((pid) => `<li class="add">${playerCell(P[pid] || { id: pid, name: pid }, { sub: statsLine(adds[pid], pid) })}</li>`).join('');
    const d = Object.keys(drops).map((pid) => `<li class="drop">${playerCell(P[pid] || { id: pid, name: pid })}</li>`).join('');
    body = `<div class="move">${teamChip(ctx.team(rid))}${tx.settings?.waiver_bid != null ? `<span class="pick-chip faab">$${tx.settings.waiver_bid}</span>` : ''}<ul>${a}${d}</ul></div>`;
  }
  return `<div class="tx tx-${tx.type}"><div class="tx-meta"><span class="tag">${typeLabel}</span><span class="muted">Week ${wk} · ${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · ${timeAgo(when.getTime())}</span></div>${body}</div>`;
}

export default async function transactions(ctx, filter = 'all', teamFilter = 'all') {
  const S = ctx.S;
  const all = (await loadTransactions(S)).filter((t) => t.status === 'complete');
  const list = all.filter((t) => (filter === 'all' || t.type === filter || (filter === 'adds' && (t.type === 'waiver' || t.type === 'free_agent'))) && (teamFilter === 'all' || (t.roster_ids || []).includes(Number(teamFilter))));

  // Summary analytics
  const per = Object.fromEntries(S.teams.map((t) => [t.rid, { trades: 0, adds: 0, faab: 0 }]));
  const pickups = [];
  for (const t of all) {
    for (const rid of t.roster_ids || []) if (per[rid]) { if (t.type === 'trade') per[rid].trades++; else per[rid].adds += Object.keys(t.adds || {}).length; }
    if (t.type === 'waiver' && t.settings?.waiver_bid != null) per[t.roster_ids[0]].faab += t.settings.waiver_bid;
    if (t.type === 'waiver' || t.type === 'free_agent') for (const [pid, rid] of Object.entries(t.adds || {})) {
      const s = startedSince(S, rid, pid, t.leg);
      pickups.push({ pid, rid, week: t.leg, bid: t.settings?.waiver_bid, ...s });
    }
  }
  const best = pickups.sort(by((x) => x.started, -1)).slice(0, 8);
  const faabBars = barList(S.teams.map((t) => ({ label: esc(t.name), value: per[t.rid].faab, text: `$${per[t.rid].faab}`, tip: `${esc(t.name)}: $${per[t.rid].faab} spent on winning bids, ${per[t.rid].adds} adds` })).sort((a, b) => b.value - a.value), { fmtV: (v) => `$${v}` });
  const tradeBars = barList(S.teams.map((t) => ({ label: esc(t.name), value: per[t.rid].trades, text: String(per[t.rid].trades), tip: `${esc(t.name)}: ${per[t.rid].trades} trades`, color: 'var(--s3)' })).sort((a, b) => b.value - a.value), { fmtV: String });

  const types = [['all', 'All'], ['trade', 'Trades'], ['waiver', 'Waivers'], ['free_agent', 'Free agents'], ['commissioner', 'Commish']];
  const filters = `<div class="filters"><div class="seg">${types.map(([k, l]) => `<a href="#/transactions/${k}/${teamFilter}" class="${k === filter ? 'active' : ''}">${l}</a>`).join('')}</div>
    <select onchange="location.hash='#/transactions/${filter}/'+this.value"><option value="all">All teams</option>${S.teams.map((t) => `<option value="${t.rid}" ${String(t.rid) === teamFilter ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>`;

  return `<div class="card-head"><h2>Transactions</h2><span class="muted">${all.length} completed moves this season</span></div>
  <div class="grid-3">
    <div class="card"><h3>FAAB spent</h3>${faabBars}</div>
    <div class="card"><h3>Trades made</h3>${tradeBars}</div>
    <div class="card"><h3>Best pickups</h3><p class="muted small">Points scored in the starting lineup after the add.</p><ol class="pickups">${best.map((b) => `<li>${playerCell(ctx.players[b.pid] || { id: b.pid, name: b.pid }, { sub: `W${b.week}${b.bid != null ? ` · $${b.bid}` : ' · FA'}` })}<span class="num"><b>${fmt1(b.started)}</b></span><span class="muted small">${esc(ctx.team(b.rid)?.name || '')}</span></li>`).join('')}</ol></div>
  </div>
  ${filters}
  <div class="card tx-list">${list.length ? list.slice(0, 200).map((t) => txCard(ctx, t)).join('') : '<p class="muted">No transactions match.</p>'}</div>`;
}
