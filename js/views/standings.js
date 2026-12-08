import { esc, fmt, fmt1, pct, signed, teamChip, sortableTable, normCdf } from '../util.js';
import { probBar } from '../charts.js';
import { weekGames } from '../analytics.js';

export default async function standings(ctx) {
  const S = ctx.S;
  const A = ctx.analytics();
  let sim = null;
  if (ctx.canSim()) { try { sim = await ctx.sim(); } catch (e) { console.warn('sim failed', e); } }
  const P = S.nPlayoff;

  const rows = S.standings.map((t) => {
    const R = A.T[t.rid];
    return {
      t, rid: t.rid, rank: t.rank, name: t.name,
      wins: t.wins + t.ties / 2, record: `${t.wins}–${t.losses}${t.ties ? `–${t.ties}` : ''}`,
      h2h: R.h2h, med: R.med, pf: t.fpts, pa: t.fpa, maxPf: t.ppts || R.maxPf,
      eff: (t.ppts || R.maxPf) ? t.fpts / (t.ppts || R.maxPf) : 0,
      allPlay: R.allPlayPct, ap: R.allPlay, luck: R.luck, streak: R.streak,
      power: R.power, powerRank: R.powerRank,
      po: sim?.byRid[t.rid]?.playoff, champ: sim?.byRid[t.rid]?.champ,
    };
  });

  const cols = [
    { key: 'rank', label: '#', num: true, sort: (r) => -r.rank, render: (r) => `<span class="seed ${r.rank <= P ? 'in' : ''}" title="${r.rank <= P ? 'Playoff position' : ''}">${r.rank}</span>` },
    { key: 'name', label: 'Team', sort: (r) => r.name.toLowerCase(), render: (r) => teamChip(r.t, { sub: esc(r.t.handle) }) },
    { key: 'wins', label: 'Record', num: true, sort: (r) => r.wins * 1e5 + r.pf, render: (r) => `<b>${r.record}</b>` },
    ...(S.medianGame ? [
      { key: 'h2hw', label: 'H2H', num: true, sort: (r) => r.h2h.w, render: (r) => `${r.h2h.w}–${r.h2h.l}${r.h2h.t ? `–${r.h2h.t}` : ''}`, title: 'Head-to-head record' },
      { key: 'medw', label: 'vs Median', num: true, sort: (r) => r.med.w, render: (r) => `${r.med.w}–${r.med.l}`, title: 'Record against the weekly league median' },
    ] : []),
    { key: 'pf', label: 'PF', num: true, render: (r) => fmt(r.pf) },
    { key: 'pa', label: 'PA', num: true, render: (r) => fmt(r.pa) },
    { key: 'maxPf', label: 'Max PF', num: true, render: (r) => fmt(r.maxPf), title: 'Points with the best possible lineup every week' },
    { key: 'eff', label: 'Lineup eff.', num: true, render: (r) => pct(r.eff, 1), title: 'PF ÷ Max PF' },
    { key: 'allPlay', label: 'All-play', num: true, render: (r) => `${r.ap.w}–${r.ap.l} <span class="muted">${pct(r.allPlay)}</span>`, title: 'Record if you played every team every week' },
    { key: 'luck', label: 'Luck', num: true, render: (r) => `<span class="${r.luck > 0.5 ? 'pos-t' : r.luck < -0.5 ? 'neg-t' : ''}">${signed(r.luck)}</span>`, title: 'H2H wins minus all-play expected wins' },
    { key: 'streak', label: 'Strk', sort: (r) => (r.streak.endsWith('W') ? 1 : -1) * parseInt(r.streak || '0'), render: (r) => esc(r.streak) },
    ...(sim ? [
      { key: 'po', label: 'Playoff %', num: true, render: (r) => `${probBar(r.po)} ${pct(r.po)}`, cls: 'prob' },
      { key: 'champ', label: 'Title %', num: true, render: (r) => (r.champ ? pct(r.champ, r.champ < 0.1 ? 1 : 0) : '<span class="muted">–</span>') },
    ] : []),
  ];
  const table = sortableTable(cols, rows, { initial: { key: 'rank', dir: -1 } });

  // Hero tiles
  const leader = S.standings[0];
  const topPF = [...S.teams].sort((a, b) => b.fpts - a.fpts)[0];
  const hi = A.recs.high[0];
  const lucky = Object.values(A.T).sort((a, b) => b.luck - a.luck)[0];
  const unlucky = Object.values(A.T).sort((a, b) => a.luck - b.luck)[0];
  const tiles = `
  <div class="tiles">
    <div class="tile"><div class="tile-k">1st place</div><div class="tile-v">${teamChip(leader)}</div><div class="tile-s">${leader.wins}–${leader.losses} · ${fmt(leader.fpts)} PF</div></div>
    <div class="tile"><div class="tile-k">Most points</div><div class="tile-v">${teamChip(topPF)}</div><div class="tile-s">${fmt(topPF.fpts)} PF · ${fmt1(A.T[topPF.rid].avg)}/wk</div></div>
    ${hi ? `<div class="tile"><div class="tile-k">Season-high week</div><div class="tile-v">${teamChip(ctx.team(hi.rid))}</div><div class="tile-s">${fmt(hi.score)} in Week ${hi.week}</div></div>` : ''}
    ${A.last ? `<div class="tile"><div class="tile-k">Luckiest / unluckiest</div><div class="tile-v two">${teamChip(ctx.team(lucky.rid), { size: 18 })}<span class="pos-t">${signed(lucky.luck)}</span></div><div class="tile-v two">${teamChip(ctx.team(unlucky.rid), { size: 18 })}<span class="neg-t">${signed(unlucky.luck)}</span></div></div>` : ''}
  </div>`;

  // This week strip
  let thisWeek = '';
  const w = S.curWeek;
  if (w) {
    try {
      const proj = await ctx.projectWeek(w);
      const games = weekGames(S, w);
      thisWeek = `<div class="card"><div class="card-head"><h2>Week ${w} matchups</h2><a href="#/matchups/${w}" class="link">Open matchups →</a></div><div class="mini-games">${games.map((g) => {
        const a = proj[g.a.roster_id], b = proj[g.b.roster_id];
        const pa = a && b ? normCdf((a.mean - b.mean) / Math.sqrt(a.sd ** 2 + b.sd ** 2 || 1)) : 0.5;
        return `<a class="mini-game" href="#/matchups/${w}">${[[g.a, a, pa], [g.b, b, 1 - pa]].map(([row, pr, p]) => `<div class="mg-row">${teamChip(ctx.team(row.roster_id), { link: false, size: 20 })}<span class="mg-pts">${fmt1(row.points || 0)}</span><span class="mg-proj muted">${fmt1(pr?.mean)}</span><span class="mg-p">${pct(p)}</span></div>`).join('')}</a>`;
      }).join('')}</div><p class="foot muted">Score · projected final · win probability. ${S.medianGame ? 'Each team also plays the weekly league median.' : ''}</p></div>`;
    } catch (e) { console.warn(e); }
  }

  return {
    html: `${tiles}${thisWeek}<div class="card"><div class="card-head"><h2>Standings</h2><span class="muted">Top ${P} make the playoffs${S.medianGame ? ' · records include median games' : ''}${sim ? ` · odds from ${sim.trials.toLocaleString()} simulations` : ''}</span></div>${table.html}</div>`,
    mount: table.mount,
  };
}
