import { esc, fmt1, fmt, pct, teamChip, playerCell, slotLabel, median, winProb, optimalLineup } from '../util.js';
import { weekGames } from '../analytics.js';
import { loadProjections, gameStatusByTeam } from '../data.js';

export default async function matchups(ctx, weekParam) {
  const S = ctx.S, P = ctx.players;
  const defaultW = S.curWeek || Math.max(1, Math.min(S.completed, S.lastWeek));
  const w = Math.max(1, Math.min(S.lastWeek, Number(weekParam) || defaultW));
  const final = w <= S.completed;
  const live = w === S.curWeek;
  const future = !final && !live;
  const games = weekGames(S, w);
  const rows = S.matchups[w] || [];
  const showProj = !final && S.isCurrent;
  const [proj, status] = showProj ? await Promise.all([loadProjections(S, w), gameStatusByTeam(S.season, w)]) : [{}, {}];
  const tp = showProj ? await ctx.projectWeek(w) : {};

  const weekNav = `<div class="weeks" role="tablist">${S.weeks.map((x) => `<a href="#/matchups/${x}" class="${x === w ? 'active' : ''} ${x > S.completed && x !== S.curWeek ? 'future' : ''} ${x >= S.pws ? 'po' : ''}" title="${x >= S.pws ? 'Playoffs' : ''}">${x >= S.pws ? `P${x - S.pws + 1}` : x}</a>`).join('')}</div>`;

  const scores = rows.map((r) => r.points || 0);
  const med = final && w < S.pws ? median(scores) : null;

  const lineupFor = (row, t) => {
    const starters = (row?.starters || []).filter((x) => x && x !== '0');
    if (starters.length || final) return row?.starters || [];
    // No lineup set yet — show the best projected lineup.
    const pool = t.players.filter((p) => !t.reserve.includes(p)).map((pid) => ({ id: pid, pos: P[pid]?.pos, fpos: P[pid]?.fpos, value: proj[pid]?.pts || 0 }));
    return optimalLineup(S.slots, pool).lineup.map((x) => x.id);
  };
  const ptsCell = (row, pid) => {
    const player = P[pid];
    const pp = proj[pid]?.pts;
    const actual = row?.players_points?.[pid];
    const st = player?.team ? status[player.team] : null;
    if (final) return `<span class="pv"><span class="ppts">${fmt1(actual ?? 0)}</span></span>`;
    const started = st === 'in_game' || st === 'complete';
    const tag = st === 'in_game' ? '<span class="live-dot" title="In progress"></span>' : '';
    return `<span class="pv"><span class="ppts">${tag}${started ? fmt1(actual ?? 0) : '–'}</span><span class="pproj">${pp != null ? fmt1(pp) : st ? '0.0' : 'BYE'}</span></span>`;
  };
  const sub = (pid) => { const o = proj[pid]?.opp; return showProj ? (o ? `vs ${esc(o)}` : P[pid] ? 'bye' : '') : ''; };

  const cards = games.map((g) => {
    const ta = ctx.team(g.a.roster_id), tb = ctx.team(g.b.roster_id);
    const la = lineupFor(g.a, ta), lb = lineupFor(g.b, tb);
    const pa = tp[ta.rid], pb = tp[tb.rid];
    const winP = winProb(pa, pb);
    const sa = g.a.points || 0, sb = g.b.points || 0;
    const head = (t, row, s, pr, p, other) => `<div class="mu-team ${final && s > other ? 'won' : ''}">${teamChip(t, { size: 34, sub: `${t.wins}–${t.losses}` })}<div class="mu-score">${final || live ? fmt(s) : '—'}${pr && !final ? `<div class="mu-proj">proj ${fmt1(pr.mean)}</div>` : ''}${p != null ? `<div class="mu-wp">${pct(p)}</div>` : ''}${med != null ? `<div class="mu-med ${s > med ? 'pos-t' : 'neg-t'}">${s > med ? 'W' : 'L'} vs median</div>` : ''}</div></div>`;
    const n = Math.max(la.length, lb.length, S.starterSlots.length);
    const lines = Array.from({ length: n }, (_, i) => {
      const a = la[i], b = lb[i];
      return `<div class="mu-line"><div class="mu-p left">${a && a !== '0' ? playerCell(P[a] || { id: a, name: a }, { nick: ta.nicks[a], sub: sub(a) }) : '<span class="muted">Empty</span>'}${a && a !== '0' ? ptsCell(g.a, a) : ''}</div><div class="mu-slot">${slotLabel(S.starterSlots[i] || '')}</div><div class="mu-p right">${b && b !== '0' ? ptsCell(g.b, b) : ''}${b && b !== '0' ? playerCell(P[b] || { id: b, name: b }, { nick: tb.nicks[b], sub: sub(b) }) : '<span class="muted">Empty</span>'}</div></div>`;
    }).join('');
    const bench = (row, t, lineup) => (row?.players || t.players).filter((p) => !lineup.includes(p)).sort((x, y) => (row?.players_points?.[y] ?? proj[y]?.pts ?? 0) - (row?.players_points?.[x] ?? proj[x]?.pts ?? 0));
    const ba = bench(g.a, ta, la), bb = bench(g.b, tb, lb);
    const benchLines = Array.from({ length: Math.max(ba.length, bb.length) }, (_, i) => `<div class="mu-line bench"><div class="mu-p left">${ba[i] ? playerCell(P[ba[i]] || { id: ba[i], name: ba[i] }, { nick: ta.nicks[ba[i]] }) + ptsCell(g.a, ba[i]) : ''}</div><div class="mu-slot">BN</div><div class="mu-p right">${bb[i] ? ptsCell(g.b, bb[i]) + playerCell(P[bb[i]] || { id: bb[i], name: bb[i] }, { nick: tb.nicks[bb[i]] }) : ''}</div></div>`).join('');
    const wpBar = winP != null ? `<div class="wp-bar" data-tip="${esc(`${ta.name} ${pct(winP)} · ${tb.name} ${pct(1 - winP)}`)}"><span style="width:${winP * 100}%"></span></div>` : '';
    return `<article class="card mu" data-matchup="${w}:${ta.rid}:${tb.rid}">${g.label ? `<div class="mu-label">${esc(g.label)}</div>` : ''}<div class="mu-head">${head(ta, g.a, sa, pa, winP, sb)}<div class="mu-vs">vs</div>${head(tb, g.b, sb, pb, winP != null ? 1 - winP : null, sa)}</div>${wpBar}<div class="mu-lines">${lines}</div><details class="mu-bench"><summary>Bench</summary>${benchLines}</details></article>`;
  }).join('');

  const legend = showProj ? '<p class="muted foot">Left number: points scored. Right number: RotoWire projection under league scoring. Projected totals and win probability come from simulating this week\'s NFL games play by play (see <a href="#/weeklysim/' + w + '">Weekly Simulation</a>): points already scored are locked in and the remaining games are played out thousands of times.</p>' : '';
  const medianNote = med != null && S.medianGame ? `<div class="card slim"><b>League median this week: ${fmt(med)}</b> <span class="muted">— teams above it earn an extra win.</span></div>` : '';
  const empty = !games.length ? `<div class="card"><p class="muted">${w >= S.pws ? 'Playoff matchups appear once the bracket is set.' : 'No matchups for this week.'}</p></div>` : '';

  return `<div class="card-head"><h2>Week ${w} ${w >= S.pws ? '· Playoffs' : ''} ${live ? (Object.values(status).some((x) => x !== 'pre_game') ? '<span class="tag live">Live</span>' : '<span class="tag">This week</span>') : future ? '<span class="tag">Upcoming</span>' : '<span class="tag">Final</span>'}</h2></div>${weekNav}${medianNote}${legend}<div class="mu-grid">${cards}</div>${empty}`;
}
