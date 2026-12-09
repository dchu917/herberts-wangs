// Team tendencies that player projections do not carry: how willing a team is to go for it on
// fourth down. From ESPN's public team totals (fourth-down tries, punts, field-goal tries).
//
// Teams differ and it lasts: across 2023-2026 the share of fourth-down decisions that were tries
// ran from about 11% to 34% by team, and a team's share correlates about 0.45 with its share the
// next season. One season is around 125 decisions, which is noisy, so each team is pulled toward
// the league average (N0 below is the sample size at which the team's own record counts for half).
const ESPN_ABBR = { WSH: 'WAS', LA: 'LAR' };
const N0 = 180, PREV_W = 0.5;
// The engine's untouched fourth-down rules reproduce a league where about this share of fourth-down
// decisions are tries (the 2023-2026 average). Every team-season is measured against it, so a season
// in which the whole league went for it more (2025: 22.7%) gets a higher starting point for every team.
const REF_SHARE = 0.2025;
export const tendencyUrl = (season) => `https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/statistics/byteam?region=us&lang=en&contentorigin=espn&limit=32&season=${season}&seasontype=2`;

/** ESPN's by-team statistics -> { TEAM: { go, punt, fga, games } } (the team's own offense). */
export function parseByTeam(d) {
  const names = Object.fromEntries((d?.categories || []).map((c) => [c.name, c.names]));
  const out = {};
  for (const t of d?.teams || []) {
    const v = {}, seen = new Set();
    for (const c of t.categories || []) {
      if (seen.has(c.name)) continue; // the second copy of each category is the opponents' totals
      seen.add(c.name);
      (names[c.name] || []).forEach((n, i) => { v[`${c.name}.${n}`] = c.values?.[i]; });
    }
    const ab = t.team?.abbreviation; if (!ab) continue;
    out[ESPN_ABBR[ab] || ab] = { go: v['miscellaneous.fourthDownAttempts'] || 0, punt: v['punting.punts'] || 0, fga: v['kicking.fieldGoalAttempts'] || 0, games: v['general.gamesPlayed'] || 0 };
  }
  return out;
}

/**
 * cur, prev: parseByTeam() of the season being simulated and the one before (either may be null).
 * Each team-season gets its own number: that season's record (plus last season's at half weight)
 * pulled toward that season's league average.
 * Returns { TEAM: { go, share, league, n } }: go is the multiplier the engine applies to a team's
 * chance of going for it when it has a choice. GO_POW converts a gap in share into a gap in that
 * chance (forced tries late in games do not move, so the chance has to move a little more).
 */
const GO_POW = 2.4; // measured: the simulated share of tries moves with about the 0.41 power of the dial
// level: false measures each team against its own season's league average instead of REF_SHARE (the
// backtest uses it, because last season's league-wide level says little about this season's)
export function goTendencies(cur, prev, { prevW = PREV_W, level = true } = {}) {
  const teams = new Set([...Object.keys(cur || {}), ...Object.keys(prev || {})]), raw = {};
  let A = 0, N = 0;
  for (const k of teams) {
    const c = cur?.[k], p = prev?.[k];
    const a = (c?.go || 0) + prevW * (p?.go || 0), n = a + (c ? c.punt + c.fga : 0) + prevW * (p ? p.punt + p.fga : 0);
    raw[k] = { a, n }; A += a; N += n;
  }
  if (!N) return {};
  const league = A / N, out = {};
  for (const [k, { a, n }] of Object.entries(raw)) {
    const share = n ? league + (a / n - league) * (n / (n + N0)) : league;
    out[k] = { go: Math.min(2.2, Math.max(0.4, (share / (level ? REF_SHARE : league)) ** GO_POW)), share, league, n: Math.round(n) };
  }
  return out;
}

const mem = new Map();
/** Browser loader, cached for the session and for 12 hours in localStorage. */
export function loadTendencies(season, fetchJson) {
  const key = `hw-tend:${season}`;
  if (!mem.has(key)) mem.set(key, (async () => {
    try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.at < 12 * 36e5) return c.v; } catch { /* refetch */ }
    const [cur, prev] = await Promise.all([fetchJson(tendencyUrl(season)), fetchJson(tendencyUrl(Number(season) - 1))]);
    const v = goTendencies(cur ? parseByTeam(cur) : null, prev ? parseByTeam(prev) : null);
    try { if (Object.keys(v).length) localStorage.setItem(key, JSON.stringify({ at: Date.now(), v })); } catch { /* storage full */ }
    return v;
  })());
  return mem.get(key);
}
