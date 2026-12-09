// Player prop lines and game lines from ESPN's public feeds (DraftKings numbers).
// They are used only as checks on the simulation, never to tune it.
// Only the season, week and ESPN's own game and team ids are sent.
// Pure module apart from the fetch function passed in, so it also runs in Node.

const ESPN_ABBR = { WSH: 'WAS', LA: 'LAR' };
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';
// ESPN prop type id -> market key in js/simcore.js
export const PROP_TYPES = { 8: 'pass_yd', 9: 'pass_cmp', 10: 'pass_td', 11: 'rush_att', 12: 'rush_yd', 13: 'rec_yd', 14: 'rec', 15: 'pass_int', 16: 'pass_att', 18: 'pass_rush_yd', 20: 'rush_rec_yd' };
// Markets where the posted line sits near the middle of the distribution, so "half over, half under" is a fair test.
export const MEDIAN_MARKETS = ['pass_yd', 'rush_yd', 'rec_yd', 'rec', 'pass_cmp', 'pass_att', 'rush_att', 'rush_rec_yd', 'pass_rush_yd'];

export const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[.'’]/g, '').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '').replace(/[^a-z]+/g, ' ').trim();

/** The week's games as ESPN lists them: [{ id, home, away, homeId, awayId, total, spread (home team's line), state }]. */
export async function loadEvents(season, w, fetchJson) {
  const d = await fetchJson(`${SITE}/scoreboard?dates=${season}&seasontype=2&week=${w}`);
  return (d?.events || []).map((ev) => {
    const c = ev.competitions?.[0], o = c?.odds?.[0];
    const side = (s) => c?.competitors?.find((x) => x.homeAway === s);
    const ab = (t) => ESPN_ABBR[t?.team?.abbreviation] || t?.team?.abbreviation;
    const h = side('home'), a = side('away');
    return {
      id: ev.id, kick: ev.date || null, home: ab(h), away: ab(a), homeId: h?.team?.id, awayId: a?.team?.id, state: c?.status?.type?.state || null,
      total: o?.overUnder > 0 ? o.overUnder : null, spread: Number.isFinite(o?.spread) ? o.spread : null, src: o ? `${o.provider?.name || 'Sportsbook'} via ESPN` : null,
      homeScore: h?.score != null ? Number(h.score) : null, awayScore: a?.score != null ? Number(a.score) : null,
    };
  }).filter((e) => e.id && e.home && e.away);
}

/** Closing game line for a finished game (the scoreboard drops it once the game ends). */
export async function loadClosingLine(eventId, fetchJson) {
  const d = await fetchJson(`${CORE}/events/${eventId}/competitions/${eventId}/odds?lang=en&region=us&limit=10`);
  const o = (d?.items || []).find((x) => x.overUnder > 0 && Number.isFinite(x.spread));
  return o ? { total: o.overUnder, spread: o.spread } : null;
}

/** Prop lines for one game: [{ espn, market, line }]. The feed is sorted by type and the ones used here come first. */
export async function loadGameProps(eventId, fetchJson) {
  const out = new Map();
  for (let page = 1; page <= 3; page++) {
    const d = await fetchJson(`${CORE}/events/${eventId}/competitions/${eventId}/odds/100/propBets?lang=en&region=us&limit=400&page=${page}`);
    const items = d?.items || [];
    let past = false;
    for (const it of items) {
      const tid = Number(it.type?.id);
      if (tid > 20) { past = true; continue; }
      const market = PROP_TYPES[tid], line = it.current?.target?.value, espn = /athletes\/(\d+)/.exec(it.athlete?.$ref || '')?.[1];
      if (!market || !espn || !Number.isFinite(line)) continue;
      out.set(`${espn}:${market}`, { espn, market, line, open: it.open?.target?.value ?? null });
    }
    if (past || items.length < 400 || page >= (d?.pageCount || 1)) break;
  }
  return [...out.values()];
}

/** ESPN roster for one team: [{ espn, name, pos, team, status, statusDate }]. Gives names for prop lines and dated injury tags. */
export async function loadRoster(teamId, fetchJson) {
  const d = await fetchJson(`${SITE}/teams/${teamId}/roster`);
  const team = ESPN_ABBR[d?.team?.abbreviation] || d?.team?.abbreviation, out = [];
  for (const g of d?.athletes || []) for (const a of g.items || []) {
    const pos = a.position?.abbreviation;
    if (!['QB', 'RB', 'WR', 'TE', 'FB'].includes(pos)) continue;
    const inj = (a.injuries || [])[0];
    out.push({ espn: String(a.id), name: a.fullName || a.displayName, pos, team, status: inj?.status || (g.position === 'injuredReserveOrOut' ? 'Out' : null), statusDate: inj?.date || null });
  }
  return out;
}

/** Everything for one week: games, rosters of the teams playing, and prop lines. Failures leave gaps rather than throw. */
export async function loadWeekMarket(season, w, fetchJson, { props = true, closing = false } = {}) {
  const events = await loadEvents(season, w, fetchJson).catch(() => []);
  const teamIds = [...new Set(events.flatMap((e) => [e.homeId, e.awayId]).filter(Boolean))];
  const [rosters, lines, closes] = await Promise.all([
    Promise.all(teamIds.map((id) => loadRoster(id, fetchJson).catch(() => []))),
    // prop lines are posted after the game line, so a game with no line yet has none to fetch
    props ? Promise.all(events.map((e) => (closing || e.total != null ? loadGameProps(e.id, fetchJson).catch(() => []) : []))) : [],
    closing ? Promise.all(events.map((e) => (e.total == null ? loadClosingLine(e.id, fetchJson).catch(() => null) : null))) : [],
  ]);
  events.forEach((e, i) => { const c = closes[i]; if (c) { e.total = c.total; e.spread = c.spread; e.src = 'Closing line via ESPN'; } });
  return { events, athletes: rosters.flat(), props: lines.flatMap((l, i) => l.map((p) => ({ ...p, event: events[i].id }))) };
}

/** Match ESPN athletes to Sleeper players by name (and team or position when names collide). */
export function matchAthletes(athletes, sleeperPlayers) {
  const byName = new Map();
  for (const p of sleeperPlayers) { const k = normName(p.name); if (k) (byName.get(k) || byName.set(k, []).get(k)).push(p); }
  const out = new Map();
  for (const a of athletes) {
    const c = byName.get(normName(a.name)); if (!c) continue;
    const hit = c.length === 1 ? c[0] : c.find((p) => p.team === a.team && p.pos === a.pos) || c.find((p) => p.team === a.team) || c.find((p) => p.pos === a.pos);
    if (hit) out.set(a.espn, hit.id);
  }
  return out;
}

/**
 * Score a list of prop rows: [{ market, line, pOver, med, actual? }].
 * Returns per-market summaries plus an overall record of how the simulation's leans did (when results are known).
 */
export function summarizeProps(rows, labels = {}) {
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const by = {};
  for (const r of rows) (by[r.market] ||= []).push(r);
  const markets = Object.entries(by).map(([market, rs]) => {
    const done = rs.filter((r) => r.actual != null && r.actual !== r.line);
    return {
      market, label: labels[market] || market, n: rs.length, line: mean(rs.map((r) => r.line)), med: mean(rs.map((r) => r.med)),
      bias: mean(rs.map((r) => r.med - r.line)), mae: mean(rs.map((r) => Math.abs(r.med - r.line))), pOver: mean(rs.map((r) => r.pOver)),
      near: mean(rs.map((r) => (r.pOver >= 0.4 && r.pOver <= 0.6 ? 1 : 0))),
      played: done.length, wentOver: done.length ? mean(done.map((r) => (r.actual > r.line ? 1 : 0))) : null,
    };
  });
  const med = rows.filter((r) => MEDIAN_MARKETS.includes(r.market));
  const done = med.filter((r) => r.actual != null && r.actual !== r.line);
  const lean = done.filter((r) => r.pOver >= 0.58 || r.pOver <= 0.42);
  const brier = done.length ? mean(done.map((r) => (r.pOver - (r.actual > r.line ? 1 : 0)) ** 2)) : null;
  return {
    markets, n: med.length, pOver: mean(med.map((r) => r.pOver)), near: mean(med.map((r) => (r.pOver >= 0.4 && r.pOver <= 0.6 ? 1 : 0))),
    played: done.length, brier, leans: lean.length, leanRight: lean.length ? mean(lean.map((r) => ((r.pOver > 0.5) === (r.actual > r.line) ? 1 : 0))) : null,
  };
}
