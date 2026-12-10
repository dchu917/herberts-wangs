// Analytics > Penalty luck. Fantasy points on plays that a flag wiped out, by player and by the
// fantasy team that started him. Everything is precomputed by tools/penalties.mjs into
// data/penalties/<season>.json (one file per season); this view only lays it out.
import { esc, fmt, fmt1, pct, signed, teamChip, posBadge, by, sortableTable } from '../util.js';
import { barList } from '../charts.js';
import { loadSeason } from '../data.js';

const files = new Map();
const load = (season) => {
  if (!files.has(season)) files.set(season, fetch(`data/penalties/${season}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return files.get(season);
};
const section = (title, sub, body) => `<div class="card"><div class="card-head"><h2>${title}</h2>${sub ? `<span class="muted">${sub}</span>` : ''}</div>${body}</div>`;
const player = (pid, name) => `<button class="link-plain" data-player="${esc(pid)}">${esc(name)}</button>`;
const DRIVE = { same: 'He scored later in the drive', td: 'Drive still scored a touchdown', none: 'Drive did not score a touchdown' };
const ROUND = { playoff: 'Playoff game', placement: 'Placement game', consolation: 'Consolation game' };

export default async function penalties(ctx) {
  const S = ctx.S;
  const [D, all, seasons] = await Promise.all([load(S.season), Promise.all(ctx.seasons.map((s) => load(s.season))), Promise.all(ctx.seasons.map((s) => loadSeason(s.id)))]);
  if (!D) return section('Penalty luck', '', `<p class="muted">No penalty data for ${esc(S.season)} yet. It is built by <code>tools/penalties.mjs</code> once a week of NFL games has finished.</p>`);
  const team = (rid) => S.teamById.get(Number(rid));
  const chip = (rid, size = 20) => teamChip(team(rid), { size });
  const net = (t) => t.lost - t.saved;
  const T = D.teams.filter((t) => team(t.rid));

  // ---- tiles ----
  const worst = [...T].sort(by(net, -1))[0];
  const tiles = `<div class="tiles">
    <div class="tile"><div class="tile-k">Fantasy points wiped out</div><div class="tile-v">${fmt(D.total.pts, 0)}</div><div class="tile-s">across the NFL · ${D.games} games · ${fmt1(D.total.pts / D.games)} a game</div></div>
    <div class="tile"><div class="tile-k">From this league's starters</div><div class="tile-v">${fmt(D.total.starters, 0)}</div><div class="tile-s">${fmt1(D.total.starters / Math.max(1, T.length))} a team · most: ${esc(worst ? team(worst.rid).name : '–')} ${worst ? fmt1(net(worst)) : ''}</div></div>
    <div class="tile"><div class="tile-k">Touchdowns called back</div><div class="tile-v">${D.total.tds}</div><div class="tile-s">${D.total.tdDrive} of those drives still ended in a touchdown · ${D.total.tdSame} by the same player</div></div>
    <div class="tile"><div class="tile-k">Matchups flags would have flipped</div><div class="tile-v">${D.flips.length}</div><div class="tile-s">if every wiped play had counted and nothing else changed</div></div>
  </div>`;

  // ---- by fantasy team ----
  const netBars = barList([...T].sort(by(net, -1)).map((t) => ({ label: esc(team(t.rid).name), value: net(t), tip: `<b>${esc(team(t.rid).name)}</b><br>Lost ${fmt1(t.lost)} · given back ${fmt1(t.saved)}<br>${t.top.map((p) => `${esc(p.name)} ${fmt1(p.pts)}`).join('<br>')}` })), { color: 'var(--s8)' });
  const diff = (t) => net(t) - t.opp;
  const diffBars = barList([...T].sort(by(diff, -1)).map((t) => ({ label: esc(team(t.rid).name), value: diff(t), text: signed(diff(t)), color: diff(t) >= 0 ? 'var(--s8)' : 'var(--s1)', tip: `<b>${esc(team(t.rid).name)}</b><br>Flags took ${fmt1(net(t))} from them<br>and ${fmt1(t.opp)} from their opponents` })), { min: Math.min(-1, ...T.map(diff)) });
  const teamTable = sortableTable([
    { key: 'name', label: 'Team', sort: (t) => team(t.rid).name, render: (t) => chip(t.rid) },
    { key: 'lost', label: 'Lost', num: true, render: (t) => fmt1(t.lost), title: 'Fantasy points on wiped plays by players this team started' },
    { key: 'saved', label: 'Given back', num: true, render: (t) => fmt1(t.saved), title: 'Interceptions thrown by a starter and wiped by a flag' },
    { key: 'net', label: 'Net', num: true, sort: net, render: (t) => `<b>${fmt1(net(t))}</b>` },
    { key: 'opp', label: 'Opponents’ net', num: true, render: (t) => fmt1(t.opp), title: 'What flags took from whoever this team played each week' },
    { key: 'diff', label: 'Against opponents', num: true, sort: diff, render: (t) => `<span class="${diff(t) > 0 ? 'neg-t' : 'pos-t'}">${signed(diff(t))}</span>` },
    { key: 'tds', label: 'TDs called back', num: true },
    { key: 'bench', label: 'On the bench', num: true, render: (t) => fmt1(t.bench), title: 'Wiped points by players who were on this roster but not started' },
    { key: 'top', label: 'Biggest loss', sort: (t) => t.top[0]?.pts || 0, render: (t) => (t.top[0] ? `<span class="nowrap" data-tip="${esc(t.top.map((p) => `${esc(p.name)} ${fmt1(p.pts)}`).join('<br>'))}">${player(t.top[0].pid, t.top[0].name)} <span class="muted">${fmt1(t.top[0].pts)}</span></span>` : '<span class="muted">–</span>') },
  ], T, { initial: { key: 'net', dir: -1 } });

  // ---- flipped matchups ----
  const flips = D.flips.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Week</th><th>Loser</th><th class="num">Real score</th><th>Winner</th><th class="num">With wiped plays back</th><th>Biggest wiped plays</th></tr></thead>${D.flips.map((f) => `<tbody data-matchup="${f.w}:${f.lose}:${f.win}" title="Open this matchup"><tr>
      <td>${f.w}${ROUND[f.round] ? ` <span class="tag">${ROUND[f.round]}</span>` : ''}</td><td>${chip(f.lose, 18)}</td><td class="num">${fmt(f.lp)}–${fmt(f.wp)}</td><td>${chip(f.win, 18)}</td><td class="num"><b>${fmt(f.la)}</b>–${fmt(f.wa)}</td>
      <td>${f.top.map((p) => `${esc(p.name)} <span class="muted">${fmt1(p.pts)}</span>`).join(', ') || '<span class="muted">small plays only</span>'}</td></tr></tbody>`).join('')}</table></div>`
    : '<p class="muted">No result this season would have flipped.</p>';

  // ---- players ----
  const playerTable = sortableTable([
    { key: 'name', label: 'Player', render: (p) => `${player(p.pid, p.name)} <span class="muted small">${posBadge(p.pos)} ${esc(p.team || '')}</span>` },
    { key: 'lost', label: 'Points lost', num: true, render: (p) => `<b>${fmt1(p.lost)}</b>` },
    { key: 'n', label: 'Plays wiped', num: true },
    { key: 'td', label: 'TDs called back', num: true, render: (p) => (p.td ? `${p.td}${p.tdKept ? ` <span class="muted small">(${p.tdKept} scored anyway)</span>` : ''}` : '–') },
    { key: 'saved', label: 'Given back', num: true, render: (p) => (p.saved ? fmt1(p.saved) : '–'), title: 'Interceptions wiped by a flag' },
    { key: 'net', label: 'Net', num: true, sort: (p) => p.lost - p.saved, render: (p) => fmt1(p.lost - p.saved) },
    { key: 'owner', label: 'Fantasy team', sort: (p) => ctx.ownerOf(p.pid)?.name || 'zzz', render: (p) => { const o = ctx.ownerOf(p.pid); return o ? teamChip(o, { size: 18 }) : '<span class="muted">–</span>'; } },
  ], D.players.slice(0, 40), { initial: { key: 'lost', dir: -1 } });

  // ---- biggest plays ----
  const plays = `<div class="table-wrap"><table class="data"><thead><tr><th>Week</th><th>Player</th><th>Play wiped out</th><th class="num">Points</th><th>Flag</th><th>Then</th><th>Started by</th></tr></thead><tbody>${D.plays.slice(0, 12).map((p) => `<tr>
    <td>${p.w}</td><td>${player(p.pid, p.name)} <span class="muted small">${esc(p.game.replace(' VS ', ' vs '))}</span></td><td class="nowrap">${p.yd}-yard ${p.td ? 'touchdown' : 'gain'}</td><td class="num"><b>${fmt1(p.pts)}</b></td>
    <td>${esc(p.foul)} <span class="muted small">on ${esc(p.by)}</span></td><td class="muted">${DRIVE[p.drive] || ''}</td><td>${p.rid != null && team(p.rid) ? chip(p.rid, 18) : '<span class="muted">no one</span>'}</td></tr>`).join('')}</tbody></table></div>`;

  // ---- every season, by manager ----
  const owners = new Map(), cur = seasons[0];
  for (const Sx of seasons) for (const t of Sx.teams) if (t.ownerId && !owners.has(t.ownerId)) owners.set(t.ownerId, { ...t, rid: (cur.teams.find((x) => x.ownerId === t.ownerId) || {}).rid ?? null });
  const have = ctx.seasons.map((s, i) => ({ season: s.season, d: all[i] })).filter((x) => x.d).reverse();
  const agg = new Map();
  for (const { season, d } of have) {
    for (const t of d.teams) { if (!t.oid) continue; const o = agg.get(t.oid) || agg.set(t.oid, { oid: t.oid, yrs: {}, net: 0, opp: 0, fl: 0, fw: 0 }).get(t.oid); o.yrs[season] = t.lost - t.saved; o.net += t.lost - t.saved; o.opp += t.opp; o.rids = { ...o.rids, [season]: t.rid }; }
    for (const f of d.flips) for (const o of agg.values()) { if (o.rids?.[season] === f.lose) o.fl++; if (o.rids?.[season] === f.win) o.fw++; }
  }
  const oChip = (oid) => { const o = owners.get(oid); return o ? teamChip(o, { size: 20, link: o.rid != null }) : '<span class="muted">—</span>'; };
  const allTable = have.length > 1 ? sortableTable([
    { key: 'name', label: 'Manager', sort: (r) => owners.get(r.oid)?.name || '', render: (r) => oChip(r.oid) },
    ...have.map(({ season, d }) => ({ key: `y${season}`, label: season === String(ctx.seasons[0].season) && d.fantasyThrough < 17 ? `${season} so far` : season, num: true, sort: (r) => r.yrs[season] ?? -1, render: (r) => (r.yrs[season] == null ? '<span class="muted">–</span>' : fmt1(r.yrs[season])) })),
    { key: 'net', label: 'Total', num: true, render: (r) => `<b>${fmt1(r.net)}</b>` },
    { key: 'diff', label: 'Against opponents', num: true, sort: (r) => r.net - r.opp, render: (r) => `<span class="${r.net - r.opp > 0 ? 'neg-t' : 'pos-t'}">${signed(r.net - r.opp)}</span>` },
    { key: 'fl', label: 'Losses flags would flip', num: true },
    { key: 'fw', label: 'Wins flags would flip', num: true },
  ], [...agg.values()], { initial: { key: 'net', dir: -1 } }) : null;

  const ownShare = D.total.pts ? D.side.own / D.total.pts : 0;
  const notes = `<p class="muted small foot"><b>How to read it.</b> A play counts when the play-by-play records a completed pass or a run and then says it was wiped out by a flag. It is priced in this league's scoring: the yards, the catch and the touchdown. An interception wiped by a flag counts the other way, as points given back.
    About ${pct(ownShare)} of the points lost came from the offense's own fouls; the biggest were ${D.fouls.slice(0, 3).map((f) => `${esc(f.foul.toLowerCase())} (${fmt(f.pts, 0)})`).join(', ')}.
    The totals are generous: they assume everything after the flag would have happened anyway, and many drives scored regardless.
    Not counted: yards gained past a foul downfield when there was no touchdown, and pass-interference yards${D.dpi.length ? ` (most drawn: ${D.dpi.slice(0, 3).map((p) => `${esc(p.name)}, ${p.n} for ${p.yd} yards`).join('; ')})` : ''}.
    As a check, the same reading of the play-by-play rebuilds real catches exactly for ${pct(D.check.rec, 1)} of player-weeks and rushing yards for ${pct(D.check.rush_yd, 1)}. Fantasy teams are counted through Week ${D.fantasyThrough}, playoffs included.</p>`;

  return {
    html: `${section('Penalty luck', `${esc(D.season)} through Week ${D.through} · fantasy points on plays that happened and then did not count`, tiles)}
    <div class="grid-2">
      <div class="card"><h2>What flags took from each team</h2><p class="muted small">Net fantasy points wiped from the players each team started.</p>${netBars}</div>
      <div class="card"><h2>Against their opponents</h2><p class="muted small">Net points lost minus what flags took from that week's opponent. Red = worse off than the teams they played.</p>${diffBars}</div>
    </div>
    ${section('By team', 'Starters only · click a column to sort', teamTable.html)}
    ${section('Matchups the flags would have flipped', 'Every wiped play added back for both sides, nothing else changed', flips)}
    ${section('Players', `Top 40 across the NFL · ${esc(D.season)}`, playerTable.html)}
    ${section('Biggest plays wiped out', '', plays)}
    ${allTable ? section('Every season', 'Net points flags took from each manager\'s starters', allTable.html) : ''}
    ${notes}`,
    mount: () => { teamTable.mount(); playerTable.mount(); allTable?.mount(); },
  };
}
