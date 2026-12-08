import { esc, fmt, fmt1, pct, signed, teamChip, playerCell, slotLabel, wl, by, ordinal } from '../util.js';
import { lineChart, SERIES } from '../charts.js';
import { loadSeasonStats, loadTradedPicks, loadTransactions } from '../data.js';
import { txCard } from './transactions.js';

const POS_ORDER = { QB: 0, RB: 1, WR: 2, TE: 3, K: 4, DEF: 5 };

export async function teamsList(ctx) {
  const S = ctx.S, A = ctx.analytics();
  const ss = await loadSeasonStats(S);
  const cards = S.standings.map((t) => {
    const R = A.T[t.rid];
    const top = [...t.players].sort((a, b) => (ss[b]?.pts || 0) - (ss[a]?.pts || 0)).slice(0, 3);
    return `<a class="card team-card" href="#/team/${t.rid}">
      <div class="tc-head">${teamChip(t, { link: false, size: 40, sub: esc(t.handle) })}<span class="seed ${t.rank <= S.nPlayoff ? 'in' : ''}">${t.rank}</span></div>
      <div class="tc-stats"><div><b>${t.wins}–${t.losses}</b><span>Record</span></div><div><b>${fmt1(t.fpts)}</b><span>PF</span></div><div><b>${R ? fmt1(R.avg) : '–'}</b><span>Avg</span></div><div><b>#${R?.powerRank ?? '–'}</b><span>Power</span></div></div>
      <div class="tc-top muted">Top scorers: ${top.map((p) => esc(ctx.players[p]?.last || p)).join(', ')}</div>
    </a>`;
  }).join('');
  return `<div class="card-head"><h2>Teams</h2><span class="muted">Select a team for its roster, picks, schedule and moves.</span></div><div class="team-grid">${cards}</div>`;
}

export async function teamView(ctx, rid) {
  const S = ctx.S, P = ctx.players, A = ctx.analytics();
  const t = ctx.team(rid);
  if (!t) return teamsList(ctx);
  const R = A.T[t.rid];
  const [ss, traded, txs] = await Promise.all([loadSeasonStats(S), loadTradedPicks(S), loadTransactions(S)]);

  // ---- roster grouped like Sleeper ----
  const pRow = (pid, slot) => {
    const st = ss[pid];
    const p = P[pid] || { id: pid, name: pid };
    return `<tr><td class="slot">${slot ? slotLabel(slot) : ''}</td><td>${playerCell(p, { nick: t.nicks[pid] })}</td><td class="num">${p.age ?? '–'}</td><td class="num">${st ? fmt1(st.pts) : '–'}</td><td class="num">${st?.gp ? fmt1(st.ppg) : '–'}</td><td class="num">${st?.posRank ? `${esc(st.pos)}${st.posRank}` : '–'}</td></tr>`;
  };
  const head = '<thead><tr><th></th><th>Player</th><th class="num">Age</th><th class="num">Pts</th><th class="num">PPG</th><th class="num">Rank</th></tr></thead>';
  const starters = t.starters.map((pid, i) => (pid && pid !== '0' ? pRow(pid, S.starterSlots[i]) : `<tr><td class="slot">${slotLabel(S.starterSlots[i])}</td><td class="muted">Empty</td><td></td><td></td><td></td><td></td></tr>`)).join('');
  const benchIds = t.players.filter((p) => !t.starters.includes(p) && !t.reserve.includes(p) && !t.taxi.includes(p)).sort(by((p) => (POS_ORDER[P[p]?.pos] ?? 9) * 1e4 - (ss[p]?.pts || 0), 1));
  const bench = benchIds.map((p) => pRow(p, 'BN')).join('');
  const ir = t.reserve.map((p) => pRow(p, 'IR')).join('');
  const taxi = t.taxi.map((p) => pRow(p, 'TX')).join('');
  const roster = `<table class="data roster">${head}<tbody>${starters}<tr class="divider"><td colspan="6">Bench</td></tr>${bench}${ir ? `<tr class="divider"><td colspan="6">Injured reserve</td></tr>${ir}` : ''}${taxi ? `<tr class="divider"><td colspan="6">Taxi squad</td></tr>${taxi}` : ''}</tbody></table>`;

  // ---- positional depth & age ----
  const posAgg = {};
  for (const pid of t.players) {
    const p = P[pid]; if (!p) continue;
    const a = (posAgg[p.pos] ||= { n: 0, pts: 0, ages: [] });
    a.n++; a.pts += ss[pid]?.pts || 0; if (p.age) a.ages.push(p.age);
  }
  const allAges = t.players.map((p) => P[p]?.age).filter(Boolean);
  const avgAge = allAges.length ? allAges.reduce((x, y) => x + y, 0) / allAges.length : null;

  // ---- weekly chart: team vs league median ----
  const xs = R.weeks.map((x) => x.week);
  const chart = lineChart({
    xs, xLabel: (x) => `W${x}`,
    series: [
      { name: t.name, color: 'var(--s1)', values: R.weeks.map((x) => ({ x: x.week, y: x.score, label: `${fmt1(x.score)} (${x.res} vs ${ctx.team(x.opp)?.name})` })) },
      { name: 'Opponent', color: 'var(--s2)', values: R.weeks.map((x) => ({ x: x.week, y: x.oppScore })), dots: false, dash: true },
      { name: 'League median', color: 'var(--text-3)', values: R.weeks.map((x) => ({ x: x.week, y: x.median })), dots: false },
    ],
  });

  // ---- schedule ----
  const sched = S.weeks.filter((w) => w <= S.regEnd).map((w) => {
    const row = (S.matchups[w] || []).find((r) => r.roster_id === t.rid);
    const opp = row && row.matchup_id != null ? (S.matchups[w] || []).find((r) => r.matchup_id === row.matchup_id && r.roster_id !== t.rid) : null;
    const res = R.weeks.find((x) => x.week === w);
    return `<tr><td><a href="#/matchups/${w}">W${w}</a></td><td>${opp ? teamChip(ctx.team(opp.roster_id), { size: 18 }) : '<span class="muted">—</span>'}</td><td class="num">${res ? fmt1(res.score) : '–'}</td><td class="num">${res ? fmt1(res.oppScore) : '–'}</td><td>${res ? wl(res.res) : w === S.curWeek ? '<span class="tag">Now</span>' : ''}</td>${S.medianGame ? `<td>${res?.mres ? wl(res.mres) : ''}</td>` : ''}</tr>`;
  }).join('');

  // ---- draft capital ----
  const seasons = [...new Set(traded.map((p) => p.season))].filter((y) => Number(y) > Number(S.season) || (Number(y) === Number(S.season) && S.status === 'pre_draft')).sort();
  const futureSeasons = seasons.length ? seasons : [String(Number(S.season) + 1), String(Number(S.season) + 2), String(Number(S.season) + 3)];
  const rounds = S.settings.draft_rounds || 4;
  const owned = [];
  for (const y of futureSeasons) for (let r = 1; r <= rounds; r++) for (const o of S.teams) {
    const tr = traded.find((p) => p.season === y && p.round === r && p.roster_id === o.rid);
    const owner = tr ? tr.owner_id : o.rid;
    if (owner === t.rid) owned.push({ y, r, from: o });
  }
  const picks = futureSeasons.map((y) => `<div class="pick-year"><b>${y}</b>${owned.filter((p) => p.y === y).sort(by((p) => p.r, 1)).map((p) => `<span class="pick-chip r${p.r}" title="Originally ${esc(p.from.name)}">R${p.r}${p.from.rid !== t.rid ? ` <small>via ${esc(p.from.name)}</small>` : ''}</span>`).join('') || '<span class="muted">none</span>'}</div>`).join('');

  const myTx = txs.filter((x) => x.status === 'complete' && (x.roster_ids || []).includes(t.rid)).slice(0, 12);

  const nav = S.standings.map((x) => `<a href="#/team/${x.rid}" class="${x.rid === t.rid ? 'active' : ''}" title="${esc(x.name)}">${x.avatar ? `<img src="${esc(x.avatar)}" alt="" width="26" height="26">` : esc(x.name[0])}</a>`).join('');

  return `
  <div class="team-switch">${nav}</div>
  <div class="card team-hero">
    ${teamChip(t, { link: false, size: 64, sub: `@${esc(t.handle)}` })}
    <div class="tiles small">
      <div class="tile"><div class="tile-k">Record</div><div class="tile-v">${t.wins}–${t.losses}${t.ties ? `–${t.ties}` : ''}</div><div class="tile-s">${ordinal(t.rank)} place</div></div>
      <div class="tile"><div class="tile-k">Points for</div><div class="tile-v">${fmt1(t.fpts)}</div><div class="tile-s">${fmt1(R.avg)}/wk · high ${fmt1(R.high)}</div></div>
      <div class="tile"><div class="tile-k">Points against</div><div class="tile-v">${fmt1(t.fpa)}</div><div class="tile-s">luck ${signed(R.luck)} wins</div></div>
      <div class="tile"><div class="tile-k">Lineup efficiency</div><div class="tile-v">${pct(R.eff, 1)}</div><div class="tile-s">${fmt1(R.benchPts)} pts left on bench</div></div>
      <div class="tile"><div class="tile-k">Power rank</div><div class="tile-v">#${R.powerRank}</div><div class="tile-s">all-play ${pct(R.allPlayPct)}</div></div>
      <div class="tile"><div class="tile-k">Roster age</div><div class="tile-v">${avgAge ? avgAge.toFixed(1) : '–'}</div><div class="tile-s">FAAB used $${t.faabUsed}</div></div>
    </div>
  </div>
  <div class="grid-2">
    <div class="card"><h2>Roster</h2><div class="table-wrap">${roster}</div>
      <div class="pos-summary">${Object.entries(posAgg).sort(by(([k]) => POS_ORDER[k] ?? 9, 1)).map(([k, v]) => `<span>${k} <b>${v.n}</b> <span class="muted">${fmt1(v.pts)} pts</span></span>`).join('')}</div></div>
    <div>
      <div class="card"><h2>Weekly scoring</h2>${chart}</div>
      <div class="card"><h2>Schedule</h2><div class="table-wrap"><table class="data compact"><thead><tr><th>Wk</th><th>Opponent</th><th class="num">PF</th><th class="num">PA</th><th>H2H</th>${S.medianGame ? '<th>Med</th>' : ''}</tr></thead><tbody>${sched}</tbody></table></div></div>
      <div class="card"><h2>Draft capital</h2>${picks}</div>
    </div>
  </div>
  <div class="card"><h2>Recent moves</h2>${myTx.length ? myTx.map((x) => txCard(ctx, x)).join('') : '<p class="muted">No moves yet.</p>'}</div>`;
}
