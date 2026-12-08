import { esc, fmt1, fmt, pct, signed, teamChip, by } from '../util.js';
import { barList, scatter, seqColor, seqText, divColor } from '../charts.js';
import { computeSeason } from '../analytics.js';

export default async function analytics(ctx) {
  const S = ctx.S, A = ctx.analytics();
  if (!A.last) return '<div class="card"><p class="muted">Analytics appear after Week 1 is scored.</p></div>';
  const prev = A.last > 1 ? computeSeason(S, ctx.players, { throughWeek: A.last - 1 }) : null;
  const T = Object.values(A.T);
  const name = (rid) => ctx.team(rid).name;

  // ---- power rankings ----
  const power = [...T].sort(by((R) => R.power, -1)).map((R) => {
    const mv = prev ? prev.T[R.rid].powerRank - R.powerRank : 0;
    const t = ctx.team(R.rid);
    return `<tr><td class="num"><b>${R.powerRank}</b></td><td class="mv ${mv > 0 ? 'up' : mv < 0 ? 'down' : ''}">${mv > 0 ? `▲${mv}` : mv < 0 ? `▼${-mv}` : '–'}</td><td>${teamChip(t, { size: 22, sub: `${t.wins}–${t.losses}` })}</td><td class="num">${R.power.toFixed(1)}</td><td class="num">${pct(R.allPlayPct)}</td><td class="num">${fmt1(R.avg)}</td><td class="num">${fmt1(R.last3)}</td></tr>`;
  }).join('');

  // ---- luck ----
  const luckChart = scatter({
    points: T.map((R) => ({ x: +R.expW.toFixed(2), y: R.h2h.w + R.h2h.t / 2, label: name(R.rid), tip: `<b>${esc(name(R.rid))}</b><br>H2H wins ${R.h2h.w}<br>All-play expected ${R.expW.toFixed(1)}<br>Luck ${signed(R.luck)}<br>PA ${fmt1(R.pa)}` })),
    xLabel: 'Expected H2H wins (all-play)', yLabel: 'Actual H2H wins',
  });
  const luckBars = barList(T.sort(by((R) => R.luck, -1)).map((R) => ({ label: esc(name(R.rid)), value: R.luck, text: signed(R.luck), color: R.luck >= 0 ? 'var(--s1)' : 'var(--s8)', tip: `${esc(name(R.rid))}: ${signed(R.luck)} wins vs all-play expectation · faced ${fmt1(R.pa / R.games)} PA/wk` })), { min: Math.min(-1, ...T.map((R) => R.luck)) });

  // ---- weekly heatmap ----
  const weeks = Array.from({ length: A.last }, (_, i) => i + 1);
  const allScores = T.flatMap((R) => R.weeks.map((w) => w.score));
  const lo = Math.min(...allScores), hi = Math.max(...allScores);
  const heat = `<div class="table-wrap"><table class="data heat weekly"><thead><tr><th>Team</th>${weeks.map((w) => `<th class="num"><a href="#/matchups/${w}">${w}</a></th>`).join('')}<th class="num">Avg</th></tr></thead><tbody>${[...T].sort(by((R) => R.avg, -1)).map((R) => `<tr><td>${teamChip(ctx.team(R.rid), { size: 18 })}</td>${weeks.map((w) => {
    const x = R.weeks.find((q) => q.week === w);
    if (!x) return '<td></td>';
    const t = (x.score - lo) / (hi - lo || 1);
    return `<td class="hc ${x.res === 'W' ? 'hw' : 'hl'}" style="background:${seqColor(t)};color:${seqText(t)}" data-tip="${esc(`<b>Week ${w}</b> · ${fmt1(x.score)} (${x.res}) vs ${esc(name(x.opp))} ${fmt1(x.oppScore)}<br>League median ${fmt1(x.median)} · beat ${x.allPlayW} of ${S.teams.length - 1} teams`)}">${Math.round(x.score)}</td>`;
  }).join('')}<td class="num"><b>${fmt1(R.avg)}</b></td></tr>`).join('')}</tbody></table></div>`;

  // ---- lineup efficiency ----
  const effBars = barList([...T].sort(by((R) => R.eff, -1)).map((R) => ({ label: esc(name(R.rid)), value: R.eff * 100, text: pct(R.eff, 1), tip: `${esc(name(R.rid))}: ${fmt1(R.pf)} of a possible ${fmt1(R.maxPf)} · ${fmt1(R.benchPts)} left on bench` })), { min: Math.floor(Math.min(...T.map((R) => R.eff * 100)) - 3), max: 100, color: 'var(--s3)' });

  // ---- positional strength (starter points per game by position, diverging vs league mean) ----
  const POS = ['QB', 'RB', 'WR', 'TE'];
  const posAvg = Object.fromEntries(POS.map((p) => [p, T.reduce((s, R) => s + (R.posPts[p] || 0) / R.games, 0) / T.length]));
  const posTable = `<div class="table-wrap"><table class="data heat"><thead><tr><th>Team</th>${POS.map((p) => `<th class="num">${p}</th>`).join('')}<th class="num">Total</th></tr></thead><tbody>${[...T].sort(by((R) => R.avg, -1)).map((R) => `<tr><td>${teamChip(ctx.team(R.rid), { size: 18 })}</td>${POS.map((p) => {
    const v = (R.posPts[p] || 0) / R.games;
    const d = (v - posAvg[p]) / (posAvg[p] || 1);
    return `<td class="num hc" style="background:${divColor(Math.max(-1, Math.min(1, d * 2.5)))}" data-tip="${esc(`${esc(name(R.rid))} ${p}: ${fmt1(v)}/wk from starters · league avg ${fmt1(posAvg[p])}`)}">${fmt1(v)}</td>`;
  }).join('')}<td class="num"><b>${fmt1(R.avg)}</b></td></tr>`).join('')}</tbody></table></div><p class="muted small">Starter points per week by position (FLEX/SF counted by the player's position). Blue = above league average, red = below.</p>`;

  // ---- scoring profile ----
  const profile = `<div class="table-wrap"><table class="data compact"><thead><tr><th>Team</th><th class="num">Avg</th><th class="num">Std dev</th><th class="num">High</th><th class="num">Low</th><th class="num">PA/wk</th></tr></thead><tbody>${[...T].sort(by((R) => R.avg, -1)).map((R) => `<tr><td>${teamChip(ctx.team(R.rid), { size: 18 })}</td><td class="num">${fmt1(R.avg)}</td><td class="num">${fmt1(R.sd)}</td><td class="num">${fmt1(R.high)}</td><td class="num">${fmt1(R.low)}</td><td class="num">${fmt1(R.pa / R.games)}</td></tr>`).join('')}</tbody></table></div>`;

  // ---- records ----
  const recList = (arr, f) => `<ol class="recs">${arr.slice(0, 5).map(f).join('')}</ol>`;
  const records = `<div class="grid-3">
    <div class="card"><h3>Highest scores</h3>${recList(A.recs.high, (r) => `<li>${teamChip(ctx.team(r.rid), { size: 18 })}<b>${fmt(r.score)}</b><span class="muted">W${r.week}</span></li>`)}</div>
    <div class="card"><h3>Biggest blowouts</h3>${recList(A.recs.blowouts, (g) => { const [w, l] = g.pa > g.pb ? [g.a, g.b] : [g.b, g.a]; return `<li>${teamChip(ctx.team(w), { size: 18 })}<span class="muted">over ${esc(name(l))}</span><b>+${fmt1(g.margin)}</b><span class="muted">W${g.week}</span></li>`; })}</div>
    <div class="card"><h3>Closest games</h3>${recList(A.recs.closest, (g) => { const [w, l] = g.pa > g.pb ? [g.a, g.b] : [g.b, g.a]; return `<li>${teamChip(ctx.team(w), { size: 18 })}<span class="muted">over ${esc(name(l))}</span><b>+${fmt(g.margin)}</b><span class="muted">W${g.week}</span></li>`; })}</div>
  </div>`;

  return `
  <div class="card"><div class="card-head"><h2>Power rankings</h2><span class="muted">Through Week ${A.last} · 40% all-play win rate, 30% points per game, 30% last-3-week average · arrows vs last week</span></div>
    <div class="table-wrap"><table class="data"><thead><tr><th class="num">#</th><th></th><th>Team</th><th class="num">Score</th><th class="num">All-play</th><th class="num">PPG</th><th class="num">Last 3</th></tr></thead><tbody>${power}</tbody></table></div></div>
  <div class="grid-2">
    <div class="card"><h2>Luck: actual vs expected wins</h2>${luckChart}<p class="muted small">Expected wins = how often your weekly score would have beaten a random opponent. Above the line = lucky.</p></div>
    <div class="card"><h2>Luck index</h2>${luckBars}</div>
  </div>
  <div class="card"><div class="card-head"><h2>Weekly scores</h2><span class="muted">Brighter = higher score · underline = H2H win · hover for details</span></div>${heat}</div>
  <div class="grid-2">
    <div class="card"><h2>Lineup efficiency</h2><p class="muted small">Actual points ÷ points from the best possible lineup each week.</p>${effBars}</div>
    <div class="card"><h2>Positional strength</h2>${posTable}</div>
  </div>
  <div class="card"><h2>Scoring profile</h2>${profile}</div>
  ${records}`;
}
