import { api, getPlayers } from './api.js';
import { CONFIG } from './config.js';
import { scorePoints } from './util.js';

const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);

// Follow the league chain: forward through the tracked user's renewed leagues,
// then backward via previous_league_id. Returns newest season first.
export async function discoverSeasons() {
  const [state, root] = await Promise.all([api.state(), api.league(CONFIG.rootLeagueId)]);
  let newest = root;
  const maxSeason = Math.max(Number(state.league_season || 0), Number(state.league_create_season || 0), Number(state.season || 0));
  for (let y = Number(root.season) + 1; y <= maxSeason; y++) {
    try {
      const leagues = (await api.userLeagues(CONFIG.trackUserId, y)) || [];
      const next = leagues.find((l) => l.previous_league_id === newest.league_id);
      if (!next) break;
      newest = next;
    } catch { break; }
  }
  const chain = [];
  let cur = newest;
  const seen = new Set();
  while (cur && !seen.has(cur.league_id)) {
    seen.add(cur.league_id);
    chain.push({ id: cur.league_id, season: cur.season, status: cur.status, name: cur.name });
    if (!cur.previous_league_id || cur.previous_league_id === '0') break;
    try { cur = await api.league(cur.previous_league_id); } catch { break; }
  }
  return { state, seasons: chain };
}

function teamFromRoster(r, users) {
  const u = users.find((x) => x.user_id === r.owner_id);
  const s = r.settings || {};
  const meta = r.metadata || {};
  const nicks = {};
  for (const k in meta) if (k.startsWith('p_nick_') && meta[k]) nicks[k.slice(7)] = meta[k];
  return {
    rid: r.roster_id,
    ownerId: r.owner_id,
    coOwners: r.co_owners || [],
    name: u?.metadata?.team_name || u?.display_name || `Team ${r.roster_id}`,
    handle: u?.display_name || '—',
    avatar: u?.metadata?.avatar || (u?.avatar ? `https://sleepercdn.com/avatars/thumbs/${u.avatar}` : null),
    wins: s.wins || 0, losses: s.losses || 0, ties: s.ties || 0,
    fpts: (s.fpts || 0) + (s.fpts_decimal || 0) / 100,
    fpa: (s.fpts_against || 0) + (s.fpts_against_decimal || 0) / 100,
    ppts: (s.ppts || 0) + (s.ppts_decimal || 0) / 100,
    faabUsed: s.waiver_budget_used || 0,
    waiverPos: s.waiver_position,
    moves: s.total_moves || 0,
    streak: meta.streak || '',
    recordStr: meta.record || '',
    players: r.players || [], starters: r.starters || [], reserve: r.reserve || [], taxi: r.taxi || [],
    nicks,
  };
}

const seasonCache = new Map();

export function loadSeason(id) {
  if (!seasonCache.has(id)) {
    const p = loadSeasonUncached(id);
    seasonCache.set(id, p);
    p.catch(() => seasonCache.delete(id));
  }
  return seasonCache.get(id);
}
export function clearSeasonCache() { seasonCache.clear(); }

async function loadSeasonUncached(id) {
  const [league, users, rosters, state] = await Promise.all([api.league(id), api.users(id), api.rosters(id), api.state()]);
  const s = league.settings || {};
  const pws = s.playoff_week_start || 15;
  const regEnd = pws - 1;
  const nPlayoff = s.playoff_teams || 6;
  const rounds = Math.ceil(Math.log2(nPlayoff));
  let lastWeek = pws + rounds - 1;
  if (s.playoff_round_type === 1) lastWeek += 1;
  if (s.playoff_round_type === 2) lastWeek = pws + rounds * 2 - 1;
  const isCurrent = league.season === state.season;
  const complete = league.status === 'complete';
  const preDraft = league.status === 'pre_draft' || league.status === 'drafting';
  let completed;
  if (complete) completed = lastWeek;
  else if (preDraft) completed = 0;
  else completed = Math.min(lastWeek, s.last_scored_leg ?? Math.max(0, (state.week || 1) - 1));
  const curWeek = !complete && !preDraft && isCurrent && state.week > completed && state.week <= lastWeek ? state.week : null;

  const weeks = range(1, lastWeek);
  const mlist = await Promise.all(weeks.map((w) => api.matchups(id, w).catch(() => [])));
  const matchups = {};
  // CONFIG.ruledOut: players who sit out from a given week on, even if Sleeper still lists them
  const ruledOut = complete ? [] : (CONFIG.ruledOut || []).filter((o) => String(o.season) === String(league.season));
  const outFrom = new Map(ruledOut.map((o) => [String(o.pid), o.from]));
  const isOut = (pid, w) => outFrom.has(String(pid)) && w >= outFrom.get(String(pid));
  weeks.forEach((w, i) => {
    const ms = mlist[i] || [];
    matchups[w] = !outFrom.size || w <= completed ? ms : ms.map((m) => ({ ...m, players: (m.players || []).filter((x) => !isOut(x, w)), starters: (m.starters || []).map((x) => (isOut(x, w) ? '0' : x)) }));
  });

  let winners = [], losers = [];
  if (complete || (curWeek && curWeek >= pws) || completed >= regEnd) {
    [winners, losers] = await Promise.all([api.winners(id).catch(() => []), api.losers(id).catch(() => [])]);
  }

  const teams = rosters.map((r) => teamFromRoster(r, users));
  // the current roster drops a ruled-out player once his first missed week has not been played yet
  const nextWeek = completed + 1;
  if (isCurrent) for (const t of teams) for (const k of ['players', 'starters']) t[k] = t[k].filter((x) => !isOut(x, nextWeek));
  const teamById = new Map(teams.map((t) => [t.rid, t]));
  const standings = [...teams].sort((a, b) => (b.wins + b.ties / 2) - (a.wins + a.ties / 2) || b.fpts - a.fpts);
  standings.forEach((t, i) => { t.rank = i + 1; });

  return {
    id, league, season: league.season, name: league.name, status: league.status,
    settings: s, scoring: league.scoring_settings || {}, slots: league.roster_positions || [],
    starterSlots: (league.roster_positions || []).filter((x) => x !== 'BN'),
    medianGame: !!s.league_average_match,
    users, rosters, teams, teamById, standings, ruledOut,
    matchups, weeks, regEnd, pws, lastWeek, nPlayoff, completed, curWeek, isCurrent, complete, state,
    winners: winners || [], losers: losers || [],
  };
}

// ---------- lazily loaded extras ----------
const extras = new Map();
function once(key, fn) {
  if (!extras.has(key)) { const p = fn(); extras.set(key, p); p.catch(() => extras.delete(key)); }
  return extras.get(key);
}

export const loadPlayers = () => getPlayers();

export function loadTransactions(S) {
  return once(`tx:${S.id}`, async () => {
    const ws = range(0, S.lastWeek + 1);
    const lists = await Promise.all(ws.map((w) => api.transactions(S.id, w).catch(() => [])));
    const all = lists.flat().filter(Boolean);
    const seen = new Set();
    return all.filter((t) => (seen.has(t.transaction_id) ? false : seen.add(t.transaction_id)))
      .sort((a, b) => (b.status_updated || b.created) - (a.status_updated || a.created));
  });
}

export function loadTradedPicks(S) { return once(`tp:${S.id}`, () => api.tradedPicks(S.id).catch(() => [])); }
export function loadDrafts(S) { return once(`dr:${S.id}`, () => api.drafts(S.id).catch(() => [])); }
export function loadDraftPicks(did) { return once(`dp:${did}`, () => api.draftPicks(did).catch(() => [])); }
export function loadSchedule(season) { return once(`sch:${season}`, () => api.schedule(season).catch(() => [])); }

// Projected fantasy points by player for a week under league scoring.
export function loadProjections(S, week) {
  return once(`pr:${S.season}:${week}:${S.id}`, async () => {
    const rows = (await api.projections(S.season, week).catch(() => [])) || [];
    const out = {};
    for (const r of rows) out[r.player_id] = { pts: scorePoints(r.stats, S.scoring), opp: r.opponent, team: r.team, game: r.game_id };
    return out;
  });
}

// Season totals for every NFL player under league scoring.
export function loadSeasonStats(S) {
  return once(`ss:${S.season}:${S.id}`, async () => {
    const rows = (await api.seasonStats(S.season).catch(() => [])) || [];
    const out = {};
    for (const r of rows) {
      const pts = scorePoints(r.stats, S.scoring);
      const gp = r.stats?.gp || 0;
      out[r.player_id] = { pts, gp, ppg: gp ? pts / gp : 0, stats: r.stats || {}, player: r.player };
    }
    // Positional ranks by league-scoring points
    const byPos = {};
    for (const [pid, v] of Object.entries(out)) {
      const pos = v.player?.position; if (!pos) continue;
      (byPos[pos] ||= []).push([pid, v.pts]);
    }
    for (const pos in byPos) byPos[pos].sort((a, b) => b[1] - a[1]).forEach(([pid], i) => { out[pid].posRank = i + 1; out[pid].pos = pos; });
    return out;
  });
}

export function loadPlayerWeeks(pid, S) {
  return once(`pw:${pid}:${S.season}:${S.id}`, async () => {
    const d = (await api.playerWeeks(pid, S.season).catch(() => null)) || {};
    return Object.entries(d).filter(([, v]) => v).map(([w, v]) => ({ week: Number(w), opp: v.opponent, team: v.team, pts: scorePoints(v.stats, S.scoring), stats: v.stats || {} })).sort((a, b) => a.week - b.week);
  });
}

// Which NFL games have kicked off in a week: team -> 'pre_game' | 'in_game' | 'complete'.
export async function gameStatusByTeam(season, week) {
  const sched = await loadSchedule(season);
  const out = {};
  for (const g of sched || []) if (g.week === week) { out[g.home] = g.status; out[g.away] = g.status; }
  return out;
}
