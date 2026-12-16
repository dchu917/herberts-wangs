// One week of the league, simulated from the ground up. Loads projections, the
// NFL schedule, weather, injury tags and each player's history, plays every
// NFL game snap by snap in a background worker (js/simworker.js, js/pbp.js),
// then scores every fantasy team from those games. Matchup odds, playoff odds
// and the Weekly Simulation tab all read from the result of runWeek().
import { api, idbGet, idbSet } from './api.js';
import { loadSchedule } from './data.js';
import { weekGames } from './analytics.js';
import { optimalLineup, scorePoints, groupBy } from './util.js';
import { SLOT_ELIGIBILITY } from './config.js';
import * as P from './pbp.js';
import { MARKETS, marketDist } from './simcore.js';
import { buildVolModel, spreadMult, typicalCv, outProb, carryProbs } from './volatility.js';
import { loadWeekMarket, matchAthletes, summarizeProps } from './props.js';
import { loadTendencies } from './tendencies.js';
import { buildEquity, applyEquity } from './equity.js';
import { linesByPlayer, applyProps } from './propcal.js';
import { loadEvents } from './props.js';
import { W_HIST, W_LINE, W_HIST_ALONE, teamRatings, historyTarget, lineTarget, outsideTarget } from './gamepriors.js';

export const DEFAULT_TRIALS = 5000;
const ENGINE_V = 20; // bump to drop cached runs when the engine changes
const POS = new Set(['QB', 'RB', 'WR', 'TE']);

/* ------------------------------------------------------------ small stats */
export const mean = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; };
export function summarize(a) {
  const s = Float32Array.from(a).sort();
  const n = s.length, m = mean(a);
  let v = 0; for (let i = 0; i < n; i++) v += (a[i] - m) ** 2;
  const q = (p) => (n ? s[Math.min(n - 1, Math.max(0, Math.floor(p * (n - 1))))] : 0);
  return { mean: m, sd: Math.sqrt(v / Math.max(1, n - 1)), p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), lo: q(0.005), hi: q(0.995) };
}
export const share = (a, f) => { let c = 0; for (let i = 0; i < a.length; i++) if (f(a[i], i)) c++; return a.length ? c / a.length : 0; };
export function corr(a, b) {
  const ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}
const timed = async (url, ms = 6000) => {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(to); }
};

/* ---------------------------------------------------------------- weather */
// Open-Meteo forecast for each outdoor stadium (only coordinates and the date are sent).
// Returns the day's hourly forecast per game; weatherAt() then picks the hours the game is played.
async function loadForecasts(games) {
  const out = {};
  const need = games.filter((g) => {
    const st = P.STADIUMS[g.home];
    if (!st || st.dome || !g.date) return false;
    const days = (new Date(`${g.date}T12:00:00`) - Date.now()) / 864e5;
    return days > -1 && days < 15;
  });
  await Promise.all(Object.entries(groupBy(need, (g) => g.date)).map(async ([date, gs]) => {
    let data = await timed(`https://api.open-meteo.com/v1/forecast?latitude=${gs.map((g) => P.STADIUMS[g.home].lat).join(',')}&longitude=${gs.map((g) => P.STADIUMS[g.home].lon).join(',')}&hourly=temperature_2m,precipitation_probability,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&start_date=${date}&end_date=${date}`, 5000);
    if (!data) return;
    if (!Array.isArray(data)) data = [data];
    gs.forEach((g, i) => {
      const h = data[i]?.hourly; if (!h?.temperature_2m) return;
      out[g.game_id] = { off: data[i].utc_offset_seconds || 0, time: h.time || [], temp: h.temperature_2m, wind: h.wind_speed_10m, precip: h.precipitation_probability };
    });
  }));
  return out;
}

// Average the four hours from kickoff (a game runs about three and a quarter). Without a kickoff
// time, 1-4 PM local. Times in the forecast are the stadium's local time.
function weatherAt(fc, kick) {
  let i0 = 13;
  const k = kick ? Date.parse(kick) : NaN;
  if (Number.isFinite(k)) {
    const local = new Date(k + fc.off * 1000).toISOString().slice(0, 13) + ':00';
    const i = fc.time.indexOf(local);
    if (i >= 0) i0 = i;
  }
  const win = (arr) => (arr || []).slice(i0, i0 + 4).filter((x) => x != null);
  const t = win(fc.temp), w = win(fc.wind), p = win(fc.precip);
  if (!t.length || !w.length) return null;
  return { temp: mean(t), wind: mean(w), precip: p.length ? Math.max(...p) / 100 : 0.2 };
}

/* ------------------------------------------- betting market (checks only) */
// Game lines, player prop lines and dated injury tags from ESPN's public feeds
// (js/props.js). The lines never tune the simulation: they are what it is
// checked against. The saved Model snapshot fills in game lines ESPN lacks.
const MARKET_V = 3, EMPTY_MARKET = { events: [], athletes: [], props: [], lines: {} };
const marketMem = new Map();
let snapshotPromise = null;
export function loadMarket(season, w, final = false) {
  const key = `mk:${season}:${w}`;
  if (!marketMem.has(key)) marketMem.set(key, (async () => {
    const c = await idbGet(key);
    if (c && c.v === MARKET_V && Date.now() - c.at < (c.final && c.data.props.length ? 30 * 864e5 : 20 * 60e3) && (c.final || !final)) return c.data;
    const data = await loadWeekMarket(season, w, (u) => timed(u, 9000), { props: true, closing: final });
    const lines = {};
    if (String(season) === '2026') {
      snapshotPromise ||= fetch('data/model/weekly_projections_payload.json').then((r) => (r.ok ? r.json() : null)).then((d) => d?.nfl_opp || null).catch(() => null);
      const snap = (await snapshotPromise)?.[w] || {};
      for (const [team, txt] of Object.entries(snap)) {
        const m = /\(([+-]?\d+(?:\.\d+)?), O\/U (\d+(?:\.\d+)?)\)/.exec(txt);
        if (m) lines[team] = { spread: Number(m[1]), total: Number(m[2]), src: 'Model snapshot' };
      }
    }
    for (const e of data.events) if (e.total != null && e.spread != null) {
      lines[e.home] = { spread: e.spread, total: e.total, src: e.src };
      lines[e.away] = { spread: -e.spread, total: e.total, src: e.src };
    }
    data.lines = lines;
    if (data.events.length) idbSet(key, { v: MARKET_V, at: Date.now(), final, data });
    return data;
  })());
  return marketMem.get(key);
}

/* ------------------------------------------------------ player volatility */
// The spread each player should have (js/volatility.js), built from this
// season's game logs before the simulated week plus the three seasons before.
// Returns { curve, beta, pairs, persistence, players: Map pid -> { mult, n, cv, typical } }.
const volMem = new Map();
const SEASON_WT = [1, 0.6, 0.4, 0.25];
// Each player's historic share of his team's targets, carries and red-zone work (js/equity.js), from
// this season's games through week `through` and last season's.
const eqMem = new Map();
export function loadEquity(S, through) {
  const key = `${S.id}:${through}`;
  if (!eqMem.has(key)) eqMem.set(key, (async () => {
    const weeksOf = (season, n) => Promise.all(Array.from({ length: n }, (_, i) => api.weekStatsOnce(season, i + 1).catch(() => null)));
    const [cur, prev] = await Promise.all([weeksOf(S.season, through), weeksOf(String(Number(S.season) - 1), 18)]);
    return buildEquity(cur.map((x) => x || []), prev.map((x) => x || []));
  })());
  return eqMem.get(key);
}
// Every team's scoring record (js/gamepriors.js): final scores of this season's games through week
// `through` and last season's, from ESPN's scoreboard. A finished week is kept for good.
const ratMem = new Map();
async function weekScores(season, w) {
  const key = `hw-sc:${season}:${w}`;
  try { const c = JSON.parse(localStorage.getItem(key)); if (c) return c; } catch { /* refetch */ }
  const evs = await loadEvents(season, w, (u) => timed(u, 9000)).catch(() => []);
  const fin = evs.filter((e) => e.state === 'post' && e.homeScore != null && e.awayScore != null).map(({ home, away, homeScore, awayScore }) => ({ home, away, homeScore, awayScore }));
  if (evs.length && fin.length === evs.length) { try { localStorage.setItem(key, JSON.stringify(fin)); } catch { /* storage full */ } }
  return fin;
}
export function loadRatings(S, through) {
  const key = `${S.season}:${through}`;
  if (!ratMem.has(key)) ratMem.set(key, (async () => {
    const weeksOf = (season, n) => Promise.all(Array.from({ length: n }, (_, i) => weekScores(season, i + 1)));
    const [cur, prev] = await Promise.all([weeksOf(S.season, through), weeksOf(String(Number(S.season) - 1), 18)]);
    return teamRatings(cur, prev);
  })());
  return ratMem.get(key);
}
export function loadVolModel(S, w) {
  const through = Math.max(0, Math.min(w - 1, S.completed));
  const key = `hw-volm:${ENGINE_V}:${S.id}:${through}`;
  if (!volMem.has(key)) volMem.set(key, (async () => {
    try { const saved = JSON.parse(localStorage.getItem(key) || 'null'); if (saved?.curve) return { ...saved, players: new Map(Object.entries(saved.players)) }; } catch { /* recompute */ }
    const weeksOf = (season, n) => Promise.all(Array.from({ length: n }, (_, i) => api.weekStatsOnce(season, i + 1).catch(() => null)));
    const seasons = await Promise.all(SEASON_WT.map(async (wt, k) => ({ wt, weeks: await weeksOf(String(Number(S.season) - k), k === 0 ? through : 18) })));
    const model = buildVolModel(seasons, (st) => scorePoints(st, S.scoring));
    try { if (model.players.size) localStorage.setItem(key, JSON.stringify({ ...model, players: Object.fromEntries(model.players) })); } catch { /* storage full: recompute next time */ }
    return model;
  })());
  return volMem.get(key);
}

let targetsPromise = null;
const loadTargets = () => (targetsPromise ||= fetch('data/model/corr_targets.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));

/* ----------------------------------------------------------------- worker */
// prior: a promise for the previous week's { pids, fl, N } (or null). The games are tuned while it is pending.
// A feed carries one run's injuries to the week after it, in pieces, while the run is still going.
export function makeFeed() {
  const f = { chunks: [], subs: new Set(), closed: false,
    push(c) { if (f.closed) return; f.chunks.push(c); for (const s of f.subs) s(c); },
    on(cb) { if (f.closed) return () => {}; for (const c of f.chunks) cb(c); f.subs.add(cb); return () => f.subs.delete(cb); },
    close() { f.closed = true; f.chunks = []; f.subs.clear(); } };
  return f;
}
// Returns the promise with a cancel() on it. feed: where this run reports its injuries as it goes;
// priorFeed: the same from the week before, passed on to the worker piece by piece.
function runWorker(payload, onProgress, prior = null, { feed = null, priorFeed = null } = {}) {
  let stop = () => {}, off = () => {};
  const out = new Promise((resolve, reject) => {
    const wk = new Worker(new URL('./simworker.js', import.meta.url), { type: 'module' });
    wk.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress?.(0.1 + 0.88 * m.f, m.msg);
      else if (m.type === 'chunk') feed?.push({ from: m.from, to: m.to, N: m.N, pids: m.pids, fl: m.fl });
      else if (m.type === 'done') { wk.terminate(); resolve(m); } else if (m.type === 'error') { wk.terminate(); reject(new Error(m.message)); }
    };
    wk.onerror = (e) => { wk.terminate(); reject(new Error(e.message || 'The simulation worker failed to start')); };
    stop = () => { off(); wk.terminate(); resolve(null); };
    wk.postMessage({ ...payload, chained: !!prior, stream: !!feed });
    if (prior && priorFeed) off = priorFeed.on((c) => wk.postMessage({ type: 'prior-chunk', ...c }));
    if (prior) prior.then((p) => wk.postMessage({ type: 'prior', prior: p || null }), () => wk.postMessage({ type: 'prior', prior: null }));
  });
  out.cancel = () => stop();
  out.then(() => off(), () => off());
  return out;
}

// One forecast request per set of games per half hour, shared by every run of that week
// (the normal run and the injury-level variants must see the same weather).
const fcMem = new Map();
function forecastsFor(games) {
  const key = games.map((g) => g.game_id).join(','), c = fcMem.get(key);
  if (c && Date.now() - c.at < 30 * 60e3) return c.p;
  const p = loadForecasts(games);
  fcMem.set(key, { at: Date.now(), p });
  p.catch(() => fcMem.delete(key));
  return p;
}

/* -------------------------------------------------------------------- run */
/**
 * Simulate week w. Returns { empty } when Sleeper has nothing for the week,
 * otherwise the full result: every player's points in every trial (pts), who
 * sat out or left early in each trial (fl), NFL game scores, and each fantasy
 * team's score in every trial (teams[].score).
 */
// variant: '' (normal injuries), 'healthy' (everyone with a projection plays every snap) or 'heavy' (injury rates x1.5)
export const HEAVY_X = 1.5;
// prior: a promise for the result of the week before (same variant). Simulation i of this week then
// continues simulation i of that week: whoever sat or was hurt there starts this week accordingly.
export async function runWeek(ctx, S, w, { trials = DEFAULT_TRIALS, force = false, seed, onProgress, variant = '', prior = null, feed = null, priorFeed = null } = {}) {
  const t0 = performance.now();
  onProgress?.(0.02, 'Loading projections, schedule, weather and injury reports…');
  const [projRows, sched, targets] = await Promise.all([api.projections(S.season, w).catch(() => []), loadSchedule(S.season), loadTargets()]);
  const gamesAll = (sched || []).filter((g) => g.week === w);
  if (!projRows?.length || !gamesAll.length) return { empty: true, w };
  const backtest = w <= S.completed;
  // 'po', 'po:healthy', 'po:heavy': a finished season's playoff week rerun from the state at the start
  // of the playoffs. Whoever was already out for the first playoff week stays out for it; nobody knows
  // yet who gets hurt afterwards, so later weeks come from the simulation, one week leading to the next.
  // 'po16' starts the replay at Week 16 instead: real results and real injuries up to then are known.
  // With 'healthy', players who were fit when the playoffs began are put back even if they were hurt
  // before the replay starts ("what if nobody had been hurt since the playoffs began").
  const pm = /^po(\d*)(?::(.*))?$/.exec(variant), replay = !!pm, inj = replay ? pm[2] || '' : variant;
  const start = replay ? Number(pm[1]) || S.pws : null;
  const fitWeek = !replay ? null : inj === 'healthy' ? S.pws : start; // whose health everyone is restored to
  const firstRows = replay && w > fitWeek ? await api.projections(S.season, fitWeek).catch(() => []) : null;
  const known = replay ? start - 1 : Math.max(0, Math.min(w - 1, S.completed)); // last week whose results are known
  const simGames = gamesAll.filter((g) => backtest || !g.status || g.status === 'pre_game');
  const lockedTeams = new Map();
  if (!backtest) for (const g of gamesAll) if (g.status && g.status !== 'pre_game') { lockedTeams.set(g.home, g.status); lockedTeams.set(g.away, g.status); }
  const [fcRaw, market, volModel, actualRows, tend, equity, ratings] = await Promise.all([
    backtest ? {} : forecastsFor(simGames), loadMarket(S.season, w, backtest).catch(() => EMPTY_MARKET), loadVolModel(S, replay ? start : w).catch(() => null),
    backtest ? api.weekStats(S.season, w).catch(() => null) : null,
    loadTendencies(S.season, timed).catch(() => ({})),
    loadEquity(S, known).catch(() => null),
    loadRatings(S, known).catch(() => null),
  ]);
  // weather over the hours each game is played, from ESPN's kickoff time
  const kickOf = new Map((market.events || []).map((e) => [e.home, e.kick]));
  const forecasts = {};
  for (const g of simGames) { const fc = fcRaw[g.game_id], wx = fc && weatherAt(fc, kickOf.get(g.home)); if (wx) forecasts[g.game_id] = wx; }
  // injury tags: ESPN's are dated and fresher; Sleeper's fill in anyone ESPN's rosters do not list
  const espnToPid = matchAthletes(market.athletes, Object.values(ctx.players).filter((p) => POS.has(p.pos)));
  const espnStatus = new Map();
  for (const a of market.athletes) { const pid = espnToPid.get(a.espn); if (pid) espnStatus.set(pid, a.status || null); }
  const statusOf = (pid) => (backtest ? null : espnStatus.has(pid) ? espnStatus.get(pid) : ctx.players[pid]?.inj || null);
  const ahead = backtest ? 0 : Math.max(0, w - (S.curWeek || S.completed + 1));

  const chain = (replay || !backtest) && !!prior;
  const projBy = new Map(), rows = [];
  let restored = 0; const restoredTeams = new Set(), backQb = new Map(), restoredPids = new Set(), qbLift = {};
  let projList = projRows;
  if (firstRows?.length) {
    // A player who was healthy when the playoffs began but has no projection this week was hurt in
    // real life after that point. From the starting state that had not happened, so he keeps the
    // projection he had for the first playoff week.
    const playing = new Set(gamesAll.flatMap((g) => [g.home, g.away])), now = new Map(projRows.map((r) => [r.player_id, r]));
    const ptsOf = (r) => scorePoints(r?.stats || {}, S.scoring);
    projList = projRows.slice();
    for (const f of firstRows) {
      if (!f.team || !POS.has(f.player?.position) || ptsOf(f) < 4) continue;
      const cur = now.get(f.player_id), team = cur?.team || f.team;
      if (!playing.has(team) || (cur && ptsOf(cur) >= 1)) continue;
      const row = { ...f, team };
      if (cur) projList[projList.indexOf(cur)] = row; else projList.push(row);
      restored++; restoredTeams.add(team); restoredPids.add(f.player_id);
      if (f.player.position === 'QB' && (f.stats?.pass_att || 0) >= 15) backQb.set(team, f);
    }
    // A starting quarterback who is put back takes his job back: whoever filled in for him returns
    // to the role he had that first week (or to none, if he had no projection then).
    if (backQb.size) {
      const first = new Map(firstRows.map((r) => [r.player_id, r])), was = (r) => first.get(r.player_id);
      projList = projList.flatMap((r) => {
        if (r.player?.position !== 'QB' || !backQb.has(r.team) || restoredPids.has(r.player_id) || (r.stats?.pass_att || 0) < 1.5) return [r];
        const f0 = was(r);
        if ((f0?.stats?.pass_att || 0) >= 15) return [r]; // he was a starter that week too
        const tdQ = (x) => (x.stats?.pass_td || 0) + (x.stats?.rush_td || 0);
        qbLift[r.team] = Math.max(qbLift[r.team] || 1, Math.min(1.3, tdQ(backQb.get(r.team)) / Math.max(0.5, tdQ(r))));
        return f0 ? [{ ...f0, team: r.team }] : [];
      });
    }
  }
  for (const r of projList) {
    const pos = r.player?.position;
    if (!r.team || !POS.has(pos)) continue;
    const name = ctx.players[r.player_id]?.name || `${r.player?.first_name || ''} ${r.player?.last_name || ''}`.trim();
    const pts = scorePoints(r.stats, S.scoring);
    projBy.set(r.player_id, { team: r.team, pts });
    rows.push({ pid: r.player_id, pos, name, team: r.team, s: r.stats || {}, vol: spreadMult(volModel, r.player_id), out: inj === 'healthy' ? 0 : Math.min(1, (replay ? (w > start ? outProb(pos, null, w - start) : 0) : outProb(pos, statusOf(r.player_id), ahead, { known: backtest })) * (inj === 'heavy' ? HEAVY_X : 1)),
      carry: chain && inj !== 'healthy' ? carryProbs(pos, statusOf(r.player_id), inj === 'heavy' ? HEAVY_X : 1) : null });
  }
  const lines = market.lines || {};
  const games = simGames.map((g) => {
    // A replay only knows the lines posted for its first week. Where a starting quarterback has been
    // put back, the line already priced him out, so his team's side of it is lifted by how many more
    // touchdowns he was projected for than the man who filled in (30% at most). A returning runner or
    // receiver mostly takes work from teammates, so the line stands.
    const lt = lineTarget(!replay || w === start ? lines[g.home] : null);
    if (lt) [g.home, g.away].forEach((t, i) => { lt[i] *= qbLift[t] || 1; });
    const o = outsideTarget(historyTarget(ratings, g.home, g.away), lt);
    return { id: g.game_id, home: g.home, away: g.away, date: g.date, vegas: o?.pts || null, vegasW: o?.w ?? null, outside: o };
  });
  const outside = new Map(games.map((g) => [g.id, g.outside]));

  // NFL-level results are cached: they depend on projections, injuries and weather, not on fantasy lineups
  const cacheKey = `ws:${S.id}:${w}${variant ? `:${variant}` : ''}`, ids = games.map((g) => g.id).join(',');
  const ttl = backtest ? 7 * 864e5 : 30 * 60e3;
  let raw = null, cached = false;
  // the previous week's injuries in every simulation, in the form the worker wants
  const priorFl = chain ? prior.then((p) => (p && !p.empty && p.N === trials && p.W.players.length ? { pids: p.W.players.map((x) => x.pid || null), fl: p.fl, N: p.N, runId: p.runId } : null), () => null) : null;
  const sd = seed ?? ((Number(String(S.id).slice(-7)) || 1) + w * 7919 + trials) >>> 0;
  // Prop lines are the main target where they exist. A replay only knows the lines of its first week,
  // and a player who was put back has no line that fits him.
  const propLines = !replay || w === start ? linesByPlayer(market.props, espnToPid) : null;
  const engineRows = applyProps(applyEquity(rows, equity), propLines, { skip: restoredPids });
  const propN = engineRows.reduce((a, r) => a + (r.props ? 1 : 0), 0);
  const launch = () => runWorker({ games, rows: engineRows, scoring: S.scoring, tend, forecasts, trials, vegasW: 0, injuries: inj !== 'healthy', exitX: inj === 'heavy' ? HEAVY_X : 1, seed: sd }, onProgress, priorFl, { feed: backtest && !replay ? null : feed, priorFeed });
  // A week that continues another starts tuning its games at once, before it is known whether the
  // saved run still matches the week before; if it does, the worker is simply dropped.
  let job = chain && games.length ? launch() : null;
  if (!force) {
    const c = await idbGet(cacheKey);
    if (c && c.v === ENGINE_V && c.trials === trials && c.ids === ids && Date.now() - c.at < ttl
      && (c.raw.chainOf || null) === ((chain && (await priorFl)?.runId) || null)) { raw = c.raw; cached = true; job?.cancel(); }
  }
  if (!raw) {
    if (games.length) {
      raw = await (job || launch());
      delete raw.type;
      raw.runId = `${sd}:${Date.now()}`; raw.chainOf = (chain && (await priorFl)?.runId) || null;
      idbSet(cacheKey, { v: ENGINE_V, at: Date.now(), trials, ids, raw });
    } else {
      raw = { players: [], games: [], coef: [], priors: [], trials, pts: new Float32Array(0), sumSt: new Float64Array(0), fl: new Uint8Array(0), hist: new Uint16Array(0), nAct: new Uint32Array(0), gh: new Uint8Array(0), ga: new Uint8Array(0), gtc: new Float64Array(0), gwx: new Float64Array(0), ms: 0 };
    }
  }
  onProgress?.(0.99, 'Scoring fantasy teams…');
  const rowBy = new Map(rows.map((r) => [r.pid, r]));
  const res = assemble(ctx, S, w, raw, { outside, projBy, lockedTeams, backtest, replay, start, gamesAll, market, volModel, targets, rowBy, statusOf, espnToPid, actualRows, ahead });
  Object.assign(res, { propN, rows: engineRows, scoring: S.scoring, tend, start, variant, replay, restored, cached, runId: raw.runId || null, chainOf: raw.chainOf || null, chainedN: raw.chained || 0, ms: performance.now() - t0, at: new Date() });
  onProgress?.(1, '');
  return res;
}

function assemble(ctx, S, w, raw, { outside = new Map(), projBy, lockedTeams, backtest, replay = false, start = null, gamesAll, market, volModel, targets, rowBy, statusOf, espnToPid, actualRows, ahead }) {
  const N = raw.trials, { players, pts, fl } = raw, nG = raw.games.length, lines = market.lines || {};
  // projPts is Sleeper's own number; eqPts is what the engine was given once the player's share of
  // the team's work was taken from his history instead (js/equity.js)
  for (const p of players) if (p.pid && p.eqPts == null) { p.eqPts = p.projPts; const sp = projBy.get(p.pid)?.pts; if (sp != null) p.projPts = sp; }
  const arr = (i) => pts.subarray(i * N, (i + 1) * N);
  const gs = raw.games.map((g, gi) => ({
    h: raw.gh.subarray(gi * N, (gi + 1) * N), a: raw.ga.subarray(gi * N, (gi + 1) * N), tc: raw.gtc.subarray(gi * 2 * P.NTC, (gi + 1) * 2 * P.NTC),
    wind: raw.gwx[gi * 3], temp: raw.gwx[gi * 3 + 1], wet: raw.gwx[gi * 3 + 2],
  }));
  const idxOf = new Map(); players.forEach((p, i) => { if (p.pid) idxOf.set(p.pid, i); });

  // ---- availability: how often each player sat out or left early, and his numbers when active
  const sit = new Float32Array(players.length), exit = new Float32Array(players.length), actMean = new Float32Array(players.length), actCv = new Float32Array(players.length);
  for (let p = 0; p < players.length; p++) {
    let s = 0, e = 0, n = 0, a = 0, a2 = 0; const o = p * N;
    for (let i = 0; i < N; i++) { const f = fl[o + i]; if (f === 1) { s++; continue; } if (f === 2) e++; const v = pts[o + i]; n++; a += v; a2 += v * v; }
    sit[p] = s / N; exit[p] = n ? e / n : 0;
    actMean[p] = n ? a / n : 0; actCv[p] = n && actMean[p] > 0.5 ? Math.sqrt(Math.max(0, a2 / n - actMean[p] ** 2)) / actMean[p] : 0;
  }
  // his average when his whole NFL team dressed: the number that should match Sleeper's projection
  const teamHit = {};
  players.forEach((p, pi) => { if (!p.pid) return; const h = (teamHit[p.team] ||= new Uint8Array(N)), o = pi * N; for (let i = 0; i < N; i++) if (fl[o + i] === 1) h[i] = 1; });
  const fullMean = new Float32Array(players.length);
  players.forEach((p, pi) => { const h = teamHit[p.team]; let a = 0, n = 0; const o = pi * N; if (h) for (let i = 0; i < N; i++) if (!h[i]) { a += pts[o + i]; n++; } fullMean[pi] = n >= 50 ? a / n : actMean[pi]; });

  // ---- fantasy teams
  const mrows = S.matchups[w] || [];
  // a replay starts every team's highest-projected lineup from the roster it had when the playoffs began
  const useSet = !replay && (backtest || w === S.curWeek);
  const slots = S.slots.filter((s) => SLOT_ELIGIBILITY[s]);
  const fits = (slot, pid) => { const p = ctx.players[pid]; return (p?.fpos || [p?.pos]).some((z) => (SLOT_ELIGIBILITY[slot] || []).includes(z)); };
  const startRows = replay ? S.matchups[start] || [] : null;
  // a finished season's reserve list is from after the season, not from the start of its playoffs
  const reserveOf = (t) => (replay ? [] : t.reserve || []);
  const rosterOf = (t) => { const row = mrows.find((r) => r.roster_id === t.rid), r0 = startRows?.find((r) => r.roster_id === t.rid); return { row, roster: (r0?.players?.length ? r0.players : row?.players?.length ? row.players : t.players) || [] }; };
  const bestLineup = (t, roster) => optimalLineup(S.slots, roster.filter((pid) => !reserveOf(t).includes(pid)).map((pid) => ({ id: pid, pos: ctx.players[pid]?.pos, fpos: ctx.players[pid]?.fpos, value: projBy.get(pid)?.pts || 0 }))).lineup.map((x) => x.id);
  // Score one lineup in every trial. Used for each team's real lineup and for the Model tab's lineup what-ifs.
  const evalLineup = (t, row, roster, lineup) => {
    let fixed = 0, sleeper = 0, lockedN = 0; const sim = [], locked = [];
    lineup.forEach((pid, si) => {
      if (!pid || pid === '0') return;
      const pj = projBy.get(pid);
      sleeper += pj?.pts || 0;
      const lock = !backtest && pj && lockedTeams.get(pj.team);
      if (lock) { const got = (row?.players_points?.[pid] ?? 0) + (lock === 'in_game' ? 0.5 * pj.pts : 0); fixed += got; lockedN++; locked.push({ pid, team: pj.team, pts: got }); } else if (idxOf.has(pid)) sim.push({ pid, ix: idxOf.get(pid), slot: slots[si] || 'FLEX' });
    });
    // When a starter is ruled out before kickoff the manager swaps in the best bench player who fits the slot.
    // A player who leaves mid-game cannot be replaced.
    const inLineup = new Set(lineup), off = new Set([...reserveOf(t), ...(t.taxi || [])]);
    const bench = roster.filter((pid) => !inLineup.has(pid) && !off.has(pid) && idxOf.has(pid) && (projBy.get(pid)?.pts || 0) >= 1 && !lockedTeams.get(projBy.get(pid).team))
      .map((pid) => ({ pid, ix: idxOf.get(pid), pts: projBy.get(pid).pts })).sort((a, b) => b.pts - a.pts);
    for (const s of sim) s.subs = bench.filter((b) => fits(s.slot, b.pid));
    const score = new Float32Array(N), hit = new Uint8Array(N);
    let subN = 0, holes = 0, anySit = 0, anyExit = 0;
    for (let i = 0; i < N; i++) {
      let v = fixed, used = null, sat = false, left = false;
      for (const s of sim) {
        const f = fl[s.ix * N + i];
        if (f !== 1) { v += pts[s.ix * N + i]; if (f === 2) left = true; continue; }
        sat = true;
        let got = false;
        for (const b of s.subs) {
          if (fl[b.ix * N + i] === 1 || (used && used.includes(b.ix))) continue;
          v += pts[b.ix * N + i]; (used ||= []).push(b.ix); got = true; subN++; break;
        }
        if (!got) holes++;
      }
      score[i] = v; if (sat) anySit++; if (left) anyExit++; if (sat || left) hit[i] = 1;
    }
    return { fixed, lockedN, locked, sleeper, score, sim, hit, subN, holes, anySit, anyExit, bench };
  };
  const teams = S.teams.map((t) => {
    const { row, roster } = rosterOf(t);
    const set = (row?.starters || []).filter((x) => x && x !== '0');
    let lineup, lineupSrc;
    if (useSet && set.length) { lineup = row.starters; lineupSrc = 'set'; } else { lineup = bestLineup(t, roster); lineupSrc = 'best'; }
    const { fixed, lockedN, locked, sleeper, score, sim, hit, subN, holes, anySit, anyExit } = evalLineup(t, row, roster, lineup);
    const risks = sim.map((s) => ({ pid: s.pid, status: statusOf(s.pid), sit: sit[s.ix], exit: exit[s.ix], proj: projBy.get(s.pid)?.pts || 0, sub: s.subs[0] || null })).sort((a, b) => b.sit * b.proj - a.sit * a.proj);
    return { t, rid: t.rid, lineup, lineupSrc, fixed, lockedN, locked, sleeper, score, hit, starters: sim.map((s) => ({ pid: s.pid, ix: s.ix, slot: s.slot, subs: s.subs.map((b) => b.ix) })), actual: backtest ? row?.points ?? null : null, ...summarize(score),
      inj: { anySit: anySit / N, anyExit: anyExit / N, subs: subN / N, holes: holes / N, risks } };
  });
  const byRid = new Map(teams.map((x) => [x.rid, x]));
  const med = new Float32Array(N), tmp = new Float32Array(teams.length);
  for (let i = 0; i < N; i++) { for (let k = 0; k < teams.length; k++) tmp[k] = teams[k].score[i]; tmp.sort(); const m = tmp.length >> 1; med[i] = tmp.length % 2 ? tmp[m] : (tmp[m - 1] + tmp[m]) / 2; }
  for (const x of teams) x.pMed = share(x.score, (v, i) => v > med[i]);
  const pairs = weekGames(S, w).map((g) => {
    const a = byRid.get(g.a.roster_id), b = byRid.get(g.b.roster_id);
    if (!a || !b) return null;
    let wa = 0, both = 0, bothB = 0;
    for (let i = 0; i < N; i++) {
      const x = a.score[i], y = b.score[i], aw = x > y || (x === y && i % 2 === 0);
      if (aw) wa++;
      if (aw && x > med[i]) both++;
      if (!aw && y > med[i]) bothB++;
    }
    return { a, b, label: g.label, pA: wa / N, a20: both / N, b20: bothB / N };
  }).filter(Boolean);

  // ---- tuned to: Sleeper's averages (when the player is active) and real-game spreads
  const real = players.map((p, i) => ({ ...p, i })).filter((p) => !p.generic && p.projPts >= 5);
  for (const p of real) { p.sim = fullMean[p.i]; p.simAct = actMean[p.i]; p.cv = actCv[p.i]; p.cvT = typicalCv(volModel, p.pos, p.projPts); p.sit = sit[p.i]; }
  // teams missing a projected player for sure are left out of this comparison: his teammates are
  // simulated with extra work that Sleeper's projections may not have caught up with yet
  const shortTeams = new Set(players.filter((p, i) => p.pid && p.projPts >= 3 && sit[i] >= 0.9).map((p) => p.team));
  for (const p of real) p.short = shortTeams.has(p.team);
  const playing = real.filter((p) => p.sit < 0.6 && !p.short);
  const mae = mean(playing.map((p) => Math.abs(p.sim - p.projPts)));
  const posCal = ['QB', 'RB', 'WR', 'TE'].map((pos) => {
    const a = playing.filter((p) => p.pos === pos), big = a.filter((p) => p.projPts >= (pos === 'TE' ? 7 : 10) && p.cvT > 0);
    return { pos, n: a.length, proj: mean(a.map((p) => p.projPts)), sim: mean(a.map((p) => p.sim)), mae: mean(a.map((p) => Math.abs(p.sim - p.projPts))), cv: mean(big.map((p) => p.cv)), cvT: mean(big.map((p) => p.cvT)) };
  });
  const roleOf = {};
  for (const g of raw.games) for (const abbr of [g.home, g.away]) {
    const ps = playing.filter((p) => p.team === abbr);
    const top = (pos, k) => ps.filter((p) => p.pos === pos).sort((x, y) => y.projPts - x.projPts)[k];
    roleOf[abbr] = { QB1: top('QB', 0), RB1: top('RB', 0), RB2: top('RB', 1), WR1: top('WR', 0), WR2: top('WR', 1), WR3: top('WR', 2), TE1: top('TE', 0) };
  }
  const pairCorr = (ra, rb, opp) => {
    const v = [];
    for (const g of raw.games) for (const [x, y] of [[g.home, opp ? g.away : g.home], [g.away, opp ? g.home : g.away]]) {
      const pa = roleOf[x]?.[ra], pb = roleOf[y]?.[rb];
      if (pa && pb && pa !== pb) v.push(corr(arr(pa.i), arr(pb.i)));
    }
    return v.length ? mean(v) : null;
  };
  const CORR_PAIRS = [['QB1', 'WR1', false], ['QB1', 'WR2', false], ['QB1', 'WR3', false], ['QB1', 'TE1', false], ['QB1', 'RB1', false], ['WR1', 'WR2', false], ['RB1', 'RB2', false], ['QB1', 'QB1', true], ['QB1', 'WR1', true], ['RB1', 'RB1', true]];
  const corrs = nG ? CORR_PAIRS.map(([a, b, opp]) => ({ a, b, opp, sim: pairCorr(a, b, opp), emp: targets ? (opp ? targets.opp_team : targets.same_team)?.[a]?.[b] ?? null : null })) : [];

  // ---- checked against (never tuned to): game lines and player prop lines
  const evBy = new Map(market.events.map((e) => [e.home, e]));
  const gameLines = raw.games.map((g, gi) => {
    const l = lines[g.home]; if (!l) return null;
    const hs = gs[gi].tc[P.TC.PTS] / N, as = gs[gi].tc[P.NTC + P.TC.PTS] / N, ev = evBy.get(g.home);
    const fin = backtest && ev?.state === 'post' && ev.homeScore != null && ev.awayScore != null;
    const o = outside.get(g.id), hist = o?.hist || null;
    return { ...l, histTotal: hist ? hist[0] + hist[1] : null, histSpread: hist ? hist[1] - hist[0] : null, simTotal: hs + as, simSpread: as - hs, actualTotal: fin ? ev.homeScore + ev.awayScore : null, actualSpread: fin ? ev.awayScore - ev.homeScore : null };
  });
  const withLine = gameLines.filter(Boolean);
  const lineFit = withLine.length ? {
    n: withLine.length, vegas: mean(withLine.map((l) => l.total)), sim: mean(withLine.map((l) => l.simTotal)),
    gap: mean(withLine.map((l) => Math.abs(l.simTotal - l.total))), spreadGap: mean(withLine.map((l) => Math.abs(l.simSpread - l.spread))),
    sameFav: mean(withLine.map((l) => (l.spread === 0 || Math.sign(l.simSpread) === Math.sign(l.spread) ? 1 : 0))), src: withLine[0].src,
  } : null;
  const labels = Object.fromEntries(MARKETS.map((m) => [m.key, m.label]));
  const act = actualRows ? new Map(actualRows.filter((r) => r.stats?.gp).map((r) => [r.player_id, r.stats])) : null;
  const props = [];
  for (const pr of market.props || []) {
    const pid = espnToPid.get(pr.espn); if (!pid || !idxOf.has(pid)) continue;
    const i = idxOf.get(pid), d = marketDist(raw.hist, raw.nAct, i, pr.market); if (!d) continue;
    const mk = MARKETS.find((m) => m.key === pr.market), s = rowBy.get(pid)?.s || {}, a = act?.get(pid);
    props.push({ pid, i, name: players[i].name, pos: players[i].pos, team: players[i].team, market: pr.market, label: mk.label, unit: mk.unit, line: pr.line,
      pOver: d.over(pr.line), med: d.quantile(0.5), q25: d.quantile(0.25), q75: d.quantile(0.75), mean: d.mean(), proj: mk.st.reduce((x, k) => x + (s[k] || 0), 0),
      actual: a ? mk.st.reduce((x, k) => x + (a[k] || 0), 0) : null });
  }
  const propFit = props.length ? summarizeProps(props, labels) : null;

  // kickoff of every team's game this week (ESPN's time when it has one, else the schedule's date)
  const kicks = {};
  for (const g of gamesAll) { kicks[g.home] = g.date; kicks[g.away] = g.date; }
  for (const e of market.events || []) if (e.kick) { kicks[e.home] = e.kick; kicks[e.away] = e.kick; }
  return { w, N, kicks, W: { players, games: raw.games, coef: raw.coef }, pts, fl, sumSt: raw.sumSt, hist: raw.hist, nAct: raw.nAct, gs, priors: raw.priors, teams, byRid, pairs, med, backtest, ahead,
    lockedGames: gamesAll.length - nG, shortTeams: [...shortTeams], gameLines,
    // lineup what-ifs: score any lineup for a fantasy team in every trial, with the same rules as its real lineup
    lineupTools: (rid) => {
      const t = S.teamById.get(Number(rid)); if (!t) return null;
      const { row, roster } = rosterOf(t), off = new Set([...reserveOf(t), ...(t.taxi || [])]);
      // a player whose NFL game has kicked off: his score is in, so he can be neither benched nor brought in
      const isLocked = (pid) => !backtest && !!lockedTeams.get(projBy.get(pid)?.team);
      // the highest-projected lineup still open to the manager: locked starters stay in their slots
      const bestFrom = (cur) => {
        const keep = cur.map((pid) => !!pid && pid !== '0' && isLocked(pid));
        if (!keep.some(Boolean)) return bestLineup(t, roster);
        const free = optimalLineup(slots.filter((_, i) => !keep[i]), roster.filter((pid) => !reserveOf(t).includes(pid) && !isLocked(pid)).map((pid) => ({ id: pid, pos: ctx.players[pid]?.pos, fpos: ctx.players[pid]?.fpos, value: projBy.get(pid)?.pts || 0 }))).lineup.map((x) => x.id);
        let k = 0; return cur.map((pid, i) => (keep[i] ? pid : free[k++]));
      };
      return { slots, fits, best: bestLineup(t, roster), bestFrom, isLocked, score: (lineup) => evalLineup(t, row, roster, lineup),
        pool: roster.filter((pid) => !off.has(pid) && idxOf.has(pid)).map((pid) => ({ pid, proj: projBy.get(pid)?.pts || 0, locked: !!lockedTeams.get(projBy.get(pid)?.team) })) };
    }, lineFit, props, propFit, volModel, targets, mae, posCal, corrs, real, idxOf, simMs: raw.ms,
    inj: { sit, exit, actMean, actCv, statusOf } };
}

/**
 * Replays single games of an already-tuned matchup. one(seed) plays a game and returns its
 * play-by-play (log), a record per play for the field view (frames) and every player's stats (st).
 * find(side, target) looks for a game in which that side ('home' or 'away') scores `target` points.
 */
export function gameReplayer(res, gi) {
  const g = res.W.games[gi];
  const rows = res.rows.filter((r) => r.team === g.home || r.team === g.away);
  const G = P.buildWeek([{ id: g.id, home: g.home, away: g.away, date: g.date, vegas: g.vegas }], rows, res.scoring, res.tend || {}).games[0];
  P.importKnobs(G, g.knobs);
  const inj = (res.variant || '').replace(/^po:?/, '');
  G.injMode = inj === 'healthy' ? 1 : 2; G.exitX = inj === 'heavy' ? HEAVY_X : 1;
  const st = new Float32Array(G.np * P.NS), tc = new Float64Array(2 * P.NTC);
  const play = (seed, log) => { st.fill(0); tc.fill(0); const R = P.makeRng(seed >>> 0), wx = P.sampleWeather(res.priors[gi], R); P.simGame(G, R, wx, st, tc, log); return wx; };
  const newSeed = () => (Math.random() * 2 ** 32) >>> 0;
  const one = (seed = newSeed()) => {
    const log = []; log.frames = [];
    const wx = play(seed, log), coef = res.W.coef;
    const players = G.teams.flatMap((t, ti) => t.P.map((p, li) => {
      let pts = 0; const b = (G.off[ti] + li) * P.NS;
      for (let j = 0; j < P.NS; j++) pts += st[b + j] * coef[j];
      return { pid: p.pid, name: p.name, pos: p.pos, team: t.abbr, pts };
    }));
    return { log, frames: log.frames, wx, seed, home: tc[P.TC.PTS], away: tc[P.NTC + P.TC.PTS], players };
  };
  const find = (side, target, tries = 500) => {
    let best = null, bd = Infinity;
    for (let i = 0; i < tries && bd > 0; i++) {
      const seed = newSeed(); play(seed);
      const d = Math.abs((side === 'home' ? tc[P.TC.PTS] : tc[P.NTC + P.TC.PTS]) - target);
      if (d < bd) { bd = d; best = seed; }
    }
    return one(best);
  };
  return { one, find, home: g.home, away: g.away };
}
export function replayGame(res, gi) { const r = gameReplayer(res, gi).one(); return { log: r.log, wx: r.wx }; }
