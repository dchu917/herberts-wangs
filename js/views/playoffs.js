import { esc, fmt1, pct, teamChip, sortableTable } from '../util.js';
import { probBar, seqColor, seqText } from '../charts.js';

function bracketHtml(ctx) {
  const S = ctx.S;
  const live = S.winners?.some((m) => m.t1 || m.t2);
  const seedTeam = (k) => S.standings[k - 1];
  let matches;
  if (live) {
    matches = S.winners.map((m) => ({ ...m, a: ctx.team(m.t1), b: ctx.team(m.t2), aFrom: m.t1_from, bFrom: m.t2_from }));
  } else {
    const P = S.nPlayoff;
    const tpl = P <= 4 ? [[1, 1, 4], [2, 2, 3]] : P <= 6 ? [[1, 4, 5], [2, 3, 6]] : [[1, 1, 8], [2, 4, 5], [3, 3, 6], [4, 2, 7]];
    matches = tpl.map(([m, x, y]) => ({ m, r: 1, a: seedTeam(x), b: seedTeam(y), sa: x, sb: y }));
    if (P === 6) matches.push({ m: 3, r: 2, a: seedTeam(1), sa: 1, bFrom: { w: 1 } }, { m: 4, r: 2, a: seedTeam(2), sa: 2, bFrom: { w: 2 } }, { m: 5, r: 3, p: 1, aFrom: { w: 3 }, bFrom: { w: 4 } });
    else if (P === 4) matches.push({ m: 3, r: 2, p: 1, aFrom: { w: 1 }, bFrom: { w: 2 } });
    else matches.push({ m: 5, r: 2, aFrom: { w: 1 }, bFrom: { w: 2 } }, { m: 6, r: 2, aFrom: { w: 3 }, bFrom: { w: 4 } }, { m: 7, r: 3, p: 1, aFrom: { w: 5 }, bFrom: { w: 6 } });
  }
  const seedOf = (t) => (t ? S.standings.findIndex((x) => x.rid === t.rid) + 1 : null);
  const rounds = [...new Set(matches.map((m) => m.r))].sort();
  const names = (r) => (r === rounds[rounds.length - 1] ? 'Championship' : r === rounds[rounds.length - 2] ? 'Semifinals' : 'Quarterfinals');
  const score = (t, r) => {
    if (!t) return '';
    const w = S.pws + r - 1;
    const row = (S.matchups[w] || []).find((x) => x.roster_id === t.rid);
    return row && (w <= S.completed || w === S.curWeek) ? fmt1(row.points || 0) : '';
  };
  const side = (t, from, m) => t ? `<div class="br-team ${m.w && m.w === t.rid ? 'won' : ''} ${m.l && m.l === t.rid ? 'lost' : ''}"><span class="seed in">${seedOf(t)}</span>${teamChip(t, { size: 20 })}<span class="br-pts">${score(t, m.r)}</span></div>` : `<div class="br-team tbd"><span class="muted">${from ? `${from.w ? 'Winner' : 'Loser'} of M${from.w || from.l}` : 'TBD'}</span></div>`;
  return `<div class="bracket">${rounds.map((r) => `<div class="br-round"><div class="br-title">${names(r)} · Week ${S.pws + r - 1}</div>${matches.filter((m) => m.r === r && (!m.p || m.p === 1)).map((m) => `<div class="br-match" ${m.a && m.b ? `data-matchup="${S.pws + m.r - 1}:${m.a.rid}:${m.b.rid}" title="Open this matchup"` : ''}><div class="br-mid">M${m.m}</div>${side(m.a, m.aFrom, m)}${side(m.b, m.bFrom, m)}</div>`).join('')}</div>`).join('')}</div><p class="muted small">${live ? 'Sleeper bracket.' : `If the season ended today. Seeds 1–${S.nPlayoff === 6 ? '2 get byes' : S.nPlayoff}; the bracket does not reseed.`}</p>`;
}

export default async function playoffs(ctx) {
  const S = ctx.S;
  const bracket = bracketHtml(ctx);
  if (!ctx.canSim()) {
    return `<div class="card"><div class="card-head"><h2>Playoff bracket</h2></div>${bracket}</div>${S.complete ? '' : '<div class="card"><p class="muted">Playoff odds start once games have been played.</p></div>'}`;
  }
  const sim = await ctx.sim();
  const N = S.teams.length, P = sim.P;
  const rows = S.standings.map((t) => ({ t, rank: t.rank, ...sim.byRid[t.rid] }));
  const cols = [
    { key: 'rank', label: '#', num: true, sort: (r) => -r.rank, render: (r) => `<span class="seed ${r.rank <= P ? 'in' : ''}">${r.rank}</span>` },
    { key: 'name', label: 'Team', sort: (r) => r.t.name, render: (r) => teamChip(r.t, { size: 20, sub: `${r.t.wins}–${r.t.losses}` }) },
    { key: 'wins', label: 'Proj. wins', num: true, render: (r) => r.wins.toFixed(1) },
    { key: 'playoff', label: 'Playoffs', num: true, render: (r) => `${probBar(r.playoff)} ${r.playoff >= 0.9995 ? '<b class="pos-t">✓ Clinched</b>' : r.playoff <= 0.0005 ? '<span class="neg-t">✗ Out</span>' : pct(r.playoff)}`, cls: 'prob' },
    ...(sim.byes ? [{ key: 'bye', label: 'Bye', num: true, render: (r) => (r.bye >= 0.9995 ? '<b class="pos-t">✓</b>' : pct(r.bye)) }] : []),
    { key: 'final', label: 'Final', num: true, render: (r) => pct(r.final) },
    { key: 'champ', label: 'Champion', num: true, render: (r) => `${probBar(r.champ, 'var(--s4)')} ${pct(r.champ, r.champ < 0.1 && r.champ > 0 ? 1 : 0)}`, cls: 'prob' },
  ];
  const table = sortableTable(cols, rows, { initial: { key: 'rank', dir: -1 } });

  const seedHeat = `<div class="table-wrap"><table class="data heat"><thead><tr><th>Team</th>${Array.from({ length: N }, (_, k) => `<th class="num ${k === P - 1 ? 'cut' : ''}">${k + 1}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><td>${teamChip(r.t, { size: 18 })}</td>${r.seed.map((p, k) => `<td class="hc ${k === P - 1 ? 'cut' : ''}" style="background:${p > 0.0005 ? seqColor(Math.sqrt(p)) : 'transparent'};color:${seqText(Math.sqrt(p))}" data-tip="${esc(`${esc(r.t.name)} · seed ${k + 1}: <b>${pct(p, 1)}</b>`)}">${p >= 0.005 ? Math.round(p * 100) : p > 0 ? '·' : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  // What's at stake in the next unplayed regular-season week
  let stake = '';
  if (sim.firstWeek) {
    const combos = S.medianGame ? [['WW', 'Win + beat median'], ['WL', 'Win, below median'], ['LW', 'Lose, above median'], ['LL', 'Lose + below median']] : [['W', 'Win'], ['L', 'Lose']];
    const cell = (s) => {
      if (!s) return '<td class="num muted">n/a</td>';
      const v = s.po;
      const txt = v >= 0.9995 ? '✓ In' : v <= 0.0005 ? '✗ Out' : pct(v);
      return `<td class="num hc" style="background:${seqColor(v)};color:${seqText(v)}" data-tip="${esc(`Happens in ${pct(s.p, 1)} of sims · playoff odds then ${pct(v, 1)}${sim.byes ? ` · bye ${pct(s.bye, 1)}` : ''}`)}">${txt}</td>`;
    };
    stake = `<div class="card"><div class="card-head"><h2>What's at stake in Week ${sim.firstWeek}</h2><span class="muted">Playoff odds depending on this week's result</span></div><div class="table-wrap"><table class="data heat stake"><thead><tr><th>Team</th><th class="num">Now</th>${combos.map(([, l]) => `<th class="num">${l}</th>`).join('')}</tr></thead><tbody>${rows.filter((r) => r.playoff > 0.0005 && r.playoff < 0.9995).concat(rows.filter((r) => r.playoff <= 0.0005 || r.playoff >= 0.9995)).map((r) => `<tr><td>${teamChip(r.t, { size: 18 })}</td><td class="num"><b>${r.playoff >= 0.9995 ? '✓ In' : r.playoff <= 0.0005 ? '✗ Out' : pct(r.playoff)}</b></td>${combos.map(([k]) => cell(r.stake[k])).join('')}</tr>`).join('')}</tbody></table></div><p class="muted small">Clinching scenarios at a glance: “✓ In” means every simulation with that result made the playoffs. Hover a cell to see how likely that result is.</p></div>`;
  }

  return {
    html: `<div class="card"><div class="card-head"><h2>Playoff odds</h2><span class="muted">${sim.trials.toLocaleString()} seasons replayed from play-by-play simulations of the NFL games in Weeks ${S.completed + 1}–${S.lastWeek}</span></div>${table.html}</div>
    ${stake}
    <div class="card"><div class="card-head"><h2>Seed distribution</h2><span class="muted">Percent chance of finishing in each seed · line marks the playoff cut</span></div>${seedHeat}</div>
    <div class="card"><div class="card-head"><h2>Bracket</h2></div>${bracket}</div>
    <p class="muted small">${sim.simmedWeeks?.length ? `Each remaining week (${sim.simmedWeeks.join(', ')}) is first simulated game by game in the <a href="#/weeklysim">Weekly Simulation</a>; a season here picks one simulated version of each week and plays out the standings and bracket. ` : ''}More detail is on the <a href="#/about">About</a> page.</p>`,
    mount: table.mount,
  };
}
