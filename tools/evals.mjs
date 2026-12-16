#!/usr/bin/env node
// Season backtest. Replays every finished week with the same engine the site
// uses (js/simcore.js), knowing only what was known before kickoff, and scores
// the result three ways. None of these are used to tune the simulation:
//   1. Real results: do actual fantasy scores land inside the simulated ranges
//      as often as they should?
//   2. Player props: closing prop lines (ESPN / DraftKings) against the
//      simulated distributions, and against what the players then did.
//   3. Game lines: simulated totals and spreads against closing lines and finals.
// It also compares the spread the site uses with the engine's untouched
// spread, so the volatility model has to earn its place.
//
//   node tools/evals.mjs [--season 2026] [--from 1] [--to 13] [--trials 1000] [--k 1] [--quick]
// Writes data/evals/backtest_<season>.json, which the Weekly Simulation tab shows.
// Downloads are cached in tools/.cache (safe to delete).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runSim, MARKETS, marketDist } from '../js/simcore.js';
import { TC, NTC, PARAMS as ENGINE_PARAMS, STADIUMS } from '../js/pbp.js';
import { tendencyUrl, parseByTeam, goTendencies } from '../js/tendencies.js';
import { buildEquity, applyEquity, EQUITY_W } from '../js/equity.js';
import { buildVolModel, targetCv, spreadMult, outProb, SPREAD_K } from '../js/volatility.js';
import { loadWeekMarket, loadEvents, matchAthletes, summarizeProps, MEDIAN_MARKETS } from '../js/props.js';
import { PROP_W, linesByPlayer, applyProps } from '../js/propcal.js';
import { W_HIST, W_LINE, W_HIST_ALONE, teamRatings, historyTarget, lineTarget, outsideTarget } from '../js/gamepriors.js';
import { CONFIG } from '../js/config.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CACHE = path.join(ROOT, 'tools', '.cache');
fs.mkdirSync(CACHE, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEASON = String(arg('season', '2026')), TRIALS = Number(arg('trials', 1000)), K = Number(arg('k', SPREAD_K)), QUICK = process.argv.includes('--quick');
const SLEEPER = 'https://api.sleeper.app';
const POSQ = 'position[]=QB&position[]=RB&position[]=WR&position[]=TE';
const POS = new Set(['QB', 'RB', 'WR', 'TE']);

async function cached(url, { fresh = false } = {}) {
  const f = path.join(CACHE, url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 180) + '.json');
  if (!fresh && fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* refetch */ } }
  for (let tries = 0; tries < 3; tries++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) { if (r.status === 404) return null; throw new Error(`${r.status}`); }
      const j = await r.json(); fs.writeFileSync(f, JSON.stringify(j)); return j;
    } catch (e) { if (tries === 2) { console.warn('  fetch failed', url.slice(0, 90), String(e.message || e)); return null; } await new Promise((res) => setTimeout(res, 800 * (tries + 1))); }
  }
  return null;
}
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

const league = await cached(`${SLEEPER}/v1/league/${CONFIG.rootLeagueId}`);
const scoring = league.scoring_settings;
const scorePts = (s) => { let p = 0; for (const k in scoring) { const v = s?.[k]; if (v) p += v * scoring[k]; } return p; };
const state = await cached(`${SLEEPER}/v1/state/nfl`, { fresh: true });
const schedule = await cached(`${SLEEPER}/schedule/nfl/regular/${SEASON}`, { fresh: true });
const done = Math.max(0, ...schedule.filter((g) => g.status === 'complete').map((g) => g.week).filter((w) => schedule.filter((g) => g.week === w).every((g) => g.status === 'complete')));
const FROM = Number(arg('from', 1)), TO = Math.min(Number(arg('to', done)), done);
console.log(`Season ${SEASON}: weeks ${FROM}-${TO} are final (NFL week now ${state?.week}). ${TRIALS} simulations per week.`);
const sleeperPlayers = Object.entries(await cached(`${SLEEPER}/v1/players/nfl`) || {}).filter(([, p]) => p && POS.has(p.position)).map(([id, p]) => ({ id, name: p.full_name || `${p.first_name} ${p.last_name}`, pos: p.position, team: p.team }));

// game logs: this season and the three before
const stats = {};
const weekStats = async (season, w) => (stats[`${season}:${w}`] ||= await cached(`${SLEEPER}/stats/nfl/${season}/${w}?season_type=regular&${POSQ}`));
for (let k = 1; k <= 3; k++) await Promise.all(Array.from({ length: 18 }, (_, i) => weekStats(Number(SEASON) - k, i + 1)));
await Promise.all(Array.from({ length: TO }, (_, i) => weekStats(SEASON, i + 1)));
const WT = [1, 0.6, 0.4, 0.25];
const volModelFor = (through) => buildVolModel(WT.map((wt, k) => ({ wt, weeks: Array.from({ length: k === 0 ? through : 18 }, (_, i) => stats[`${Number(SEASON) - k}:${i + 1}`]) })), scorePts);

// site: what the site runs (the engine's spread x trait nudge x SPREAD_K). plain: the engine's own spread.
// wide: plain x k. curve: absolute target from the position curve x trait nudge x k.
// Append :k to scale, e.g. --variants site:1.1,plain,curve:1.06
const VARIANTS = arg('variants', QUICK ? 'site' : 'site,plain').split(',');
const MAIN = VARIANTS[0];
// Team fourth-down tendencies. To stay free of hindsight the backtest uses last season's record only
// (the site also folds in the current season to date). --tend none switches them off.
const TEND = arg('tend', 'prev');
// --equity 0..1: how much of each player's share of targets, carries and red-zone work comes from his
// history on the team rather than his projection (1 = history only, 0 = projections only; default: the site's EQUITY_W)
const EQUITY = Number(arg('equity', EQUITY_W));
// --props 0..1: how far a player's numbers move toward what his closing prop lines say (default: the site's PROP_W)
const PROPW = Number(arg('props', PROP_W));
// --minproj: only players Sleeper projects for at least this many points are scored (default 5). --dumprecs file: every scored player-week.
const MINPROJ = Number(arg('minproj', 5));
// --weather none|forecast: replay with no forecast (stadium normals, the default) or with Open-Meteo's archived
// game-day forecast over the four hours from kickoff, as the site uses for upcoming games.
const WEATHER = arg('weather', 'none');
async function pastForecasts(games, events) {
  const out = {}, kick = new Map(events.map((e) => [e.home, e.kick]));
  const need = games.filter((g) => STADIUMS[g.home] && !STADIUMS[g.home].dome && g.date);
  const byDate = {}; for (const g of need) (byDate[g.date] ||= []).push(g);
  for (const [date, gs] of Object.entries(byDate)) {
    let d = await cached(`https://historical-forecast-api.open-meteo.com/v1/forecast?latitude=${gs.map((g) => STADIUMS[g.home].lat).join(',')}&longitude=${gs.map((g) => STADIUMS[g.home].lon).join(',')}&hourly=temperature_2m,precipitation_probability,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&start_date=${date}&end_date=${date}`);
    if (!d) continue; if (!Array.isArray(d)) d = [d];
    gs.forEach((g, i) => {
      const h = d[i]?.hourly; if (!h?.temperature_2m) return;
      let i0 = 13; const k = Date.parse(kick.get(g.home) || '');
      if (Number.isFinite(k)) { const j = h.time.indexOf(new Date(k + (d[i].utc_offset_seconds || 0) * 1000).toISOString().slice(0, 13) + ':00'); if (j >= 0) i0 = j; }
      const win = (a) => (a || []).slice(i0, i0 + 4).filter((x) => x != null);
      const t = win(h.temperature_2m), w = win(h.wind_speed_10m), pp = win(h.precipitation_probability);
      if (t.length && w.length) out[g.id] = { temp: mean(t), wind: mean(w), precip: pp.length ? Math.max(...pp) / 100 : 0.2 };
    });
  }
  return out;
}
// --params sigGame=0.05,sigPassEff=0.09: try other engine settings without editing js/pbp.js
for (const kv of String(arg('params', '')).split(',').filter(Boolean)) { const [k, v] = kv.split('='); if (!(k in ENGINE_PARAMS)) throw new Error(`unknown engine setting ${k}`); ENGINE_PARAMS[k] = Number(v); }
// Sleeper's projection against the simulation as a single-number prediction: every player Sleeper projected for at least this
const VS_MIN = 0.5, vsRecs = [];
// --hist / --line: how far each team's scoring moves from what the projections imply toward its own
// scoring history and toward the closing line (defaults: the site's weights)
const WH = Number(arg('hist', W_HIST)), WL = Number(arg('line', W_LINE)), WHA = Number(arg('histalone', process.argv.includes('--hist') ? WH : W_HIST_ALONE));
const scoreWeeks = {};
const scoresOf = async (season, w) => (scoreWeeks[`${season}:${w}`] ||= (await loadEvents(season, w, (u) => cached(u)).catch(() => [])).filter((e) => e.state === 'post'));
const prevScores = WH || WHA ? await Promise.all(Array.from({ length: 18 }, (_, i) => scoresOf(Number(SEASON) - 1, i + 1))) : [];
// --eqmodel ctx|raw: shares that know which teammates played (the site's) or plain average shares. --eqdecay: weight of each week further back.
const EQMODEL = arg('eqmodel', 'ctx'), EQDECAY = arg('eqdecay', null);
const equityFor = (w) => buildEquity(Array.from({ length: w - 1 }, (_, i) => stats[`${SEASON}:${i + 1}`] || []), Array.from({ length: 18 }, (_, i) => stats[`${Number(SEASON) - 1}:${i + 1}`] || []), { model: EQMODEL, ...(EQDECAY ? { decay: Number(EQDECAY) } : {}) });
const prevTeams = TEND === 'none' ? null : await cached(tendencyUrl(Number(SEASON) - 1));
const tend = prevTeams ? goTendencies(null, parseByTeam(prevTeams), { prevW: 1, level: false }) : {};
// the league as it was in this season (walk back through previous_league_id), for real fantasy matchups
let seasonLeague = league;
while (seasonLeague && String(seasonLeague.season) !== SEASON && seasonLeague.previous_league_id) seasonLeague = await cached(`${SLEEPER}/v1/league/${seasonLeague.previous_league_id}`);
if (seasonLeague && String(seasonLeague.season) !== SEASON) seasonLeague = null;
const corrTargets = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model', 'corr_targets.json'), 'utf8')); } catch { return null; } })();
const SLOTS = ['QB1', 'RB1', 'RB2', 'WR1', 'WR2', 'WR3', 'TE1'];
const ftRows = [], fmRows = [], corrAgg = {};
const recs = Object.fromEntries(VARIANTS.map((v) => [v, []])), propRows = [], gameRows = [], avail = { n: 0, dnp: 0, simSit: 0 };
const teamAgg = {};
const rates = { n: 0, GO: 0, PUNT: 0, FGA: 0, KNEEL: 0, SPIKE: 0, TMO: 0, PLAYS: 0 };
let lastModel = null;
for (let w = FROM; w <= TO; w++) {
  const t0 = Date.now();
  const [proj, market] = await Promise.all([cached(`${SLEEPER}/projections/nfl/${SEASON}/${w}?season_type=regular&${POSQ}`), loadWeekMarket(SEASON, w, (u) => cached(u), { props: true, closing: true })]);
  const actual = new Map((stats[`${SEASON}:${w}`] || []).filter((r) => r.stats?.gp).map((r) => [r.player_id, r.stats]));
  const model = volModelFor(w - 1); lastModel = model;
  const R = WH || WHA ? teamRatings(await Promise.all(Array.from({ length: w - 1 }, (_, i) => scoresOf(SEASON, i + 1))), prevScores) : null;
  const evHome = new Map(market.events.map((e) => [e.home, e]));
  const games = schedule.filter((g) => g.week === w).map((g) => {
    const o = outsideTarget(R ? historyTarget(R, g.home, g.away) : null, WL ? lineTarget(evHome.get(g.home)) : null, { wHist: WH, wLine: WL, wHistAlone: WHA });
    return { id: g.game_id, home: g.home, away: g.away, date: g.date, vegas: o?.pts || null, vegasW: o?.w ?? null, hist: o?.hist || null };
  });
  const forecasts = WEATHER === 'forecast' ? await pastForecasts(games, market.events) : {};
  const espnToPid = matchAthletes(market.athletes, sleeperPlayers);
  const eqW = EQUITY ? equityFor(w) : null;
  const propLines = PROPW ? linesByPlayer(market.props, espnToPid) : null;
  const sleeperSt = new Map((proj || []).map((r) => [r.player_id, r.stats || {}])); // Sleeper's projected stat lines, for the over/under comparison
  const sleeperPts = new Map((proj || []).map((r) => [r.player_id, scorePts(r.stats)])); // Sleeper's own number, whatever the shares do
  for (const variant of VARIANTS) {
    const rows = (proj || []).filter((r) => r.team && POS.has(r.player?.position)).map((r) => {
      const pos = r.player.position, pts = scorePts(r.stats);
      const [kind, kk] = variant.split(':'), k = Number(kk) || K;
      return { pid: r.player_id, pos, name: `${r.player.first_name} ${r.player.last_name}`, team: r.team, s: r.stats || {}, cvT: kind === 'curve' ? targetCv(model, pos, pts, r.player_id, Number(kk) || 1) : 0,
        vol: kind === 'site' ? spreadMult(model, r.player_id, k) : kind === 'wide' ? k : 1, out: outProb(pos, null, 0, { known: true }) };
    });
    const out = runSim({ games, rows: applyProps(applyEquity(rows, eqW, { weight: EQUITY }), propLines, { weight: PROPW }), scoring, tend, forecasts, trials: TRIALS, seed: 1000 + w * 7919 + Number(arg('seed', 0)) * 104729, vegasW: 0 });
    const N = out.trials;
    out.players.forEach((p, i) => {
      const sp = sleeperPts.get(p.pid) ?? p.projPts;
      if (p.generic || !p.pid || sp < Math.min(MINPROJ, VS_MIN)) return;
      const a = actual.get(p.pid), scored = sp >= MINPROJ;
      if (variant === MAIN && scored) { avail.n++; if (!a) avail.dnp++; let s = 0; for (let t = 0; t < N; t++) if (out.fl[i * N + t] === 1) s++; avail.simSit += s / N; }
      if (!a) return;
      const v = []; for (let t = 0; t < N; t++) if (out.fl[i * N + t] !== 1) v.push(out.pts[i * N + t]);
      v.sort((x, y) => x - y);
      const act = scorePts(a), q = (f) => v[Math.min(v.length - 1, Math.floor(f * (v.length - 1)))];
      let below = 0; while (below < v.length && v[below] < act) below++;
      let same = 0; while (below + same < v.length && v[below + same] === act) same++; // ties (mostly zeros) count half
      const share = (f) => { let c = 0; for (const x of v) if (f(x)) c++; return c / v.length; };
      const m = mean(v), sdv = Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
      if (variant === MAIN && sp >= VS_MIN) vsRecs.push({ w, pos: p.pos, proj: sp, act, m, med: q(0.5) });
      if (scored) recs[variant].push({ wx: forecasts[games.find((g) => g.home === p.team || g.away === p.team)?.id] || null, w, pid: p.pid, name: p.name, pos: p.pos, team: p.team, hasProp: !!propLines?.get(p.pid), proj: sp, act, pit: (below + same / 2) / v.length,
        tail: { zero: [share((x) => x <= 1), act <= 1 ? 1 : 0], bust: [share((x) => x <= 0.35 * sp), act <= 0.35 * sp ? 1 : 0], boom: [share((x) => x >= 2 * sp), act >= 2 * sp ? 1 : 0], big: [share((x) => x >= 25), act >= 25 ? 1 : 0] }, q: [0.1, 0.25, 0.5, 0.75, 0.9].map(q), ge: [5, 10, 15, 20, 25].map((T) => share((x) => x >= T)), m, sd: sdv, mult: model.players.get(p.pid)?.mult ?? 1 });
    });
    if (variant !== MAIN) continue;
    const idxOf = new Map(); out.players.forEach((p, i) => { if (p.pid) idxOf.set(p.pid, i); });
    // ---- fantasy teams: the lineups that were really started, summed simulation by simulation.
    // "ind" is the same sum with every player's simulations shuffled apart, so players no longer move together.
    const mus = seasonLeague ? await cached(`${SLEEPER}/v1/league/${seasonLeague.league_id}/matchups/${w}`) : null;
    if (mus?.length) {
      const teams = [];
      for (const m of mus) {
        const ix = (m.starters || []).map((pid) => idxOf.get(pid)).filter((i) => i != null && actual.has(out.players[i].pid));
        if (ix.length < 6) continue;
        const tot = new Float64Array(N), ind = new Float64Array(N);
        ix.forEach((i, k) => { const sh = (k * 137) % N; for (let t = 0; t < N; t++) { tot[t] += out.pts[i * N + t]; ind[t] += out.pts[i * N + ((t + sh) % N)]; } });
        const act = ix.reduce((a, i) => a + scorePts(actual.get(out.players[i].pid)), 0), sl = ix.reduce((a, i) => a + (sleeperPts.get(out.players[i].pid) ?? 0), 0);
        teams.push({ rid: m.roster_id, mid: m.matchup_id, tot, ind, act, sl, n: ix.length, of: (m.starters || []).filter((x) => x && x !== '0').length, pts: m.points });
      }
      const dist = (a, act) => { const v = Float64Array.from(a).sort(), q = (f) => v[Math.min(N - 1, Math.floor(f * (N - 1)))], m = mean([...v]), sd = Math.sqrt(mean([...v].map((x) => (x - m) ** 2))); let b = 0; while (b < N && v[b] < act) b++; return { m, sd, pit: b / N, in80: act >= q(0.1) && act <= q(0.9) ? 1 : 0, in50: act >= q(0.25) && act <= q(0.75) ? 1 : 0, lo: act < q(0.1) ? 1 : 0, hi: act > q(0.9) ? 1 : 0 }; };
      for (const T of teams) ftRows.push({ w, act: T.act, sl: T.sl, n: T.n, of: T.of, pts: T.pts, joint: dist(T.tot, T.act), ind: dist(T.ind, T.act) });
      const byM = {}; for (const T of teams) if (T.mid != null) (byM[T.mid] ||= []).push(T);
      for (const pr of Object.values(byM)) {
        if (pr.length !== 2 || pr[0].act === pr[1].act) continue;
        const [A, B] = pr, win = (x, y) => { let c = 0; for (let t = 0; t < N; t++) c += x[t] > y[t] ? 1 : x[t] === y[t] ? 0.5 : 0; return c / N; };
        const d = Float64Array.from({ length: N }, (_, t) => A.tot[t] - B.tot[t]), di = Float64Array.from({ length: N }, (_, t) => A.ind[t] - B.ind[t]);
        const md = mean([...d]), sdd = Math.sqrt(mean([...d].map((x) => (x - md) ** 2))), mi = mean([...di]), sdi = Math.sqrt(mean([...di].map((x) => (x - mi) ** 2)));
        fmRows.push({ w, p: win(A.tot, B.tot), pInd: win(A.ind, B.ind), y: A.act > B.act ? 1 : 0, z: (A.act - B.act - md) / sdd, zInd: (A.act - B.act - mi) / sdi, sdd, sdi, slDiff: A.sl - B.sl });
      }
    }
    // ---- how players move together: simulated correlations by role, to set against real games (data/model/corr_targets.json)
    for (const g of out.games) for (const [abbr, other] of [[g.home, g.away], [g.away, g.home]]) {
      const top = (team) => { const ps = out.players.map((p, i) => ({ p, i })).filter(({ p }) => p.team === team && !p.generic && actual.has(p.pid)); const k = (pos, n) => ps.filter(({ p }) => p.pos === pos).sort((x, y) => y.p.projPts - x.p.projPts)[n]?.i; return { QB1: k('QB', 0), RB1: k('RB', 0), RB2: k('RB', 1), WR1: k('WR', 0), WR2: k('WR', 1), WR3: k('WR', 2), TE1: k('TE', 0) }; };
      const mine = top(abbr), theirs = top(other);
      const cor = (i, j) => { let si = 0, sj = 0, sij = 0, sii = 0, sjj = 0; for (let t = 0; t < N; t++) { const x = out.pts[i * N + t], y = out.pts[j * N + t]; si += x; sj += y; sij += x * y; sii += x * x; sjj += y * y; } const c = sij / N - (si / N) * (sj / N), v = (sii / N - (si / N) ** 2) * (sjj / N - (sj / N) ** 2); return v > 0 ? c / Math.sqrt(v) : null; };
      for (const a of SLOTS) for (const b of SLOTS) {
        if (mine[a] != null && mine[b] != null && a < b) { const c = cor(mine[a], mine[b]); if (c != null) { const o = (corrAgg[`same:${a}:${b}`] ||= { s: 0, n: 0 }); o.s += c; o.n++; } }
        if (mine[a] != null && theirs[b] != null && abbr === g.home) { const c = cor(mine[a], theirs[b]); if (c != null) { const o = (corrAgg[`opp:${a}:${b}`] ||= { s: 0, n: 0 }); o.s += c; o.n++; } }
      }
    }
    for (const pr of market.props) {
      const pid = espnToPid.get(pr.espn), i = pid ? idxOf.get(pid) : null; if (i == null) continue;
      const d = marketDist(out.hist, out.nAct, i, pr.market), a = actual.get(pid); if (!d) continue;
      const mk = MARKETS.find((x) => x.key === pr.market);
      const act = a ? mk.st.reduce((x, k) => x + (a[k] || 0), 0) : null, slSt = sleeperSt.get(pid);
      propRows.push({ sl: slSt ? mk.st.reduce((x, k) => x + (slSt[k] || 0), 0) : null, w, pid, name: out.players[i].name, pos: out.players[i].pos, market: pr.market, line: pr.line, pOver: d.over(pr.line), med: d.quantile(0.5), mean: d.mean(), actual: act,
        in80: act == null ? null : act >= d.quantile(0.1) && act <= d.quantile(0.9) ? 1 : 0, in50: act == null ? null : act >= d.quantile(0.25) && act <= d.quantile(0.75) ? 1 : 0 });
    }
    out.games.forEach((g, gi) => {
      const ev = market.events.find((e) => e.home === g.home); if (!ev) return;
      const b = gi * 2 * NTC, hs = out.gtc[b + TC.PTS] / N, as = out.gtc[b + NTC + TC.PTS] / N;
      for (const k of ['GO', 'PUNT', 'FGA', 'KNEEL', 'SPIKE', 'TMO', 'PLAYS']) rates[k] += (out.gtc[b + TC[k]] + out.gtc[b + NTC + TC[k]]) / N;
      rates.n += 2;
      // the winner: how often the home team won across the simulations, and where the real score fell
      const H = out.gh.subarray(gi * N, (gi + 1) * N), A = out.ga.subarray(gi * N, (gi + 1) * N);
      let pHome = 0; for (let t = 0; t < N; t++) pHome += H[t] > A[t] ? 1 : H[t] === A[t] ? 0.5 : 0;
      pHome /= N;
      const qs = (arr, f) => { const v = Float64Array.from(arr).sort(); return v[Math.floor(f * (N - 1))]; };
      // mean and spread of each side's score, the margin and the total across the simulations
      const ms = (f) => { let a = 0, b = 0; for (let t = 0; t < N; t++) { const v = f(t); a += v; b += v * v; } a /= N; return [a, Math.sqrt(Math.max(1e-9, b / N - a * a))]; };
      const dist = { h: ms((t) => H[t]), a: ms((t) => A[t]), m: ms((t) => H[t] - A[t]), tot: ms((t) => H[t] + A[t]) };
      for (const [ab, k] of [[g.home, b], [g.away, b + NTC]]) { const T = (teamAgg[ab] ||= { g: 0, go: 0, punt: 0, fga: 0, pts: 0, act: 0, na: 0 }); T.g++; T.go += out.gtc[k + TC.GO] / N; T.punt += out.gtc[k + TC.PUNT] / N; T.fga += out.gtc[k + TC.FGA] / N; T.pts += out.gtc[k + TC.PTS] / N; const sc = ab === g.home ? ev.homeScore : ev.awayScore; if (sc != null) { T.act += sc; T.na++; } }
      gameRows.push({ w, home: g.home, away: g.away, pHome, hist: games.find((x) => x.id === g.id)?.hist || null, dist, hR: [qs(H, 0.1), qs(H, 0.9)], aR: [qs(A, 0.1), qs(A, 0.9)], homeScore: ev.homeScore ?? null, awayScore: ev.awayScore ?? null, simTotal: hs + as, simSpread: as - hs, total: ev.total, spread: ev.spread, actTotal: ev.homeScore != null ? ev.homeScore + ev.awayScore : null, actSpread: ev.homeScore != null ? ev.awayScore - ev.homeScore : null });
    });
  }
  console.log(`  week ${w}: ${games.length} games, ${market.props.length} prop lines, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// ---------------------------------------------------------------- scoring
const QS = [0.1, 0.25, 0.5, 0.75, 0.9];
function scorePlayers(rs) {
  const cov = (a, lo, hi) => mean(a.map((r) => (r.pit >= lo && r.pit <= hi ? 1 : 0)));
  const pin = (a) => mean(a.map((r) => mean(QS.map((q, j) => { const d = r.act - r.q[j]; return d >= 0 ? q * d : (q - 1) * d; }))));
  const grp = (a) => ({ n: a.length, in80: r3(cov(a, 0.1, 0.9)), in50: r3(cov(a, 0.25, 0.75)), below10: r3(cov(a, 0, 0.1)), above90: r3(cov(a, 0.9, 1)), pinball: r3(pin(a)), bias: r3(mean(a.map((r) => r.act - r.m))), z: r3(Math.sqrt(mean(a.map((r) => ((r.act - r.m) / Math.max(0.5, r.sd)) ** 2)))) });
  const mults = rs.map((r) => r.mult).sort((x, y) => x - y), lo = mults[Math.floor(mults.length / 3)], hi = mults[Math.floor(2 * mults.length / 3)];
  return {
    all: grp(rs),
    pos: Object.fromEntries(['QB', 'RB', 'WR', 'TE'].map((p) => [p, grp(rs.filter((r) => r.pos === p))])),
    proj: { '5-10': grp(rs.filter((r) => r.proj < 10)), '10-15': grp(rs.filter((r) => r.proj >= 10 && r.proj < 15)), '15+': grp(rs.filter((r) => r.proj >= 15)) },
    swing: { steadier: grp(rs.filter((r) => r.mult <= lo)), middle: grp(rs.filter((r) => r.mult > lo && r.mult < hi)), swingier: grp(rs.filter((r) => r.mult >= hi)) },
    pitHist: Array.from({ length: 10 }, (_, b) => r3(mean(rs.map((r) => (Math.min(9, Math.floor(r.pit * 10)) === b ? 1 : 0))))),
  };
}
const players = Object.fromEntries(VARIANTS.map((v) => [v, scorePlayers(recs[v])]));
// ---- boom and bust rates: how often the simulation said it would happen against how often it did.
// zero: 1 point or less. bust: 35% of the projection or less. boom: double the projection or more. big: 25+ points.
const tailOf = (rs) => Object.fromEntries(['zero', 'bust', 'boom', 'big'].map((k) => [k, { sim: r3(mean(rs.map((r) => r.tail[k][0]))), real: r3(mean(rs.map((r) => r.tail[k][1]))) }]));
const tails = recs[MAIN].length ? { all: { n: recs[MAIN].length, ...tailOf(recs[MAIN]) }, pos: Object.fromEntries(['QB', 'RB', 'WR', 'TE'].map((k) => [k, tailOf(recs[MAIN].filter((r) => r.pos === k))])),
  far: { below2: r3(mean(recs[MAIN].map((r) => (r.pit < 0.02 ? 1 : 0)))), below5: r3(mean(recs[MAIN].map((r) => (r.pit < 0.05 ? 1 : 0)))), above95: r3(mean(recs[MAIN].map((r) => (r.pit > 0.95 ? 1 : 0)))), above98: r3(mean(recs[MAIN].map((r) => (r.pit > 0.98 ? 1 : 0)))) } } : null;
if (tails) console.log(`tails (sim/real): ` + ['all', 'QB', 'RB', 'WR', 'TE'].map((k) => { const t = k === 'all' ? tails.all : tails.pos[k]; return `${k} zero ${t.zero.sim}/${t.zero.real} bust ${t.bust.sim}/${t.bust.real} boom ${t.boom.sim}/${t.boom.real} big ${t.big.sim}/${t.big.real}`; }).join(' | ') + ` | far tails: below 2% ${tails.far.below2} 5% ${tails.far.below5} above 95% ${tails.far.above95} 98% ${tails.far.above98}`);
const mainKey = MAIN;
const labels = Object.fromEntries(MARKETS.map((m) => [m.key, m.label]));
if (arg('dumprecs', null)) fs.writeFileSync(arg('dumprecs'), JSON.stringify(recs[MAIN]));
const props = summarizeProps(propRows, labels);
if (arg('dumpprops', null)) fs.writeFileSync(arg('dumpprops'), JSON.stringify(propRows.map(({ w, pid, pos, market, line, med, mean: mn, actual, pOver, sl }) => ({ w, pid, pos, market, line, med, mean: mn, actual, pOver, sl }))));
if (arg('dumpgames', null)) fs.writeFileSync(arg('dumpgames'), JSON.stringify(gameRows.map((g) => ({ w: g.w, home: g.home, away: g.away, total: g.total, spread: g.spread, simTotal: g.simTotal, simSpread: g.simSpread, actTotal: g.actTotal, actSpread: g.actSpread, tot: g.dist?.tot, hist: g.hist }))));
for (const m of props.markets) { const a = propRows.filter((r) => r.market === m.market && r.in80 != null); m.in80 = mean(a.map((r) => r.in80)); m.in50 = mean(a.map((r) => r.in50)); }
const medRows = propRows.filter((r) => MEDIAN_MARKETS.includes(r.market) && r.actual != null && r.actual !== r.line);
props.reliability = [[0, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 1.01]].map(([lo, hi]) => { const a = medRows.filter((r) => r.pOver >= lo && r.pOver < hi); return { lo, hi: Math.min(1, hi), n: a.length, sim: r3(mean(a.map((r) => r.pOver))), actual: r3(mean(a.map((r) => (r.actual > r.line ? 1 : 0)))) }; });
props.lineOverRate = r3(mean(medRows.map((r) => (r.actual > r.line ? 1 : 0))));
const gl = gameRows.filter((g) => g.total != null && g.actTotal != null);
const gamesOut = gl.length ? {
  n: gl.length, simTotal: r3(mean(gl.map((g) => g.simTotal))), lineTotal: r3(mean(gl.map((g) => g.total))), actTotal: r3(mean(gl.map((g) => g.actTotal))),
  maeSimLine: r3(mean(gl.map((g) => Math.abs(g.simTotal - g.total)))), maeSimActual: r3(mean(gl.map((g) => Math.abs(g.simTotal - g.actTotal)))), maeLineActual: r3(mean(gl.map((g) => Math.abs(g.total - g.actTotal)))),
  spreadSimLine: r3(mean(gl.map((g) => Math.abs(g.simSpread - g.spread)))), spreadSimActual: r3(mean(gl.map((g) => Math.abs(g.simSpread - g.actSpread)))), spreadLineActual: r3(mean(gl.map((g) => Math.abs(g.spread - g.actSpread)))),
  favSim: r3(mean(gl.filter((g) => g.actSpread !== 0).map((g) => (Math.sign(g.simSpread) === Math.sign(g.actSpread) ? 1 : 0)))), favLine: r3(mean(gl.filter((g) => g.actSpread !== 0 && g.spread !== 0).map((g) => (Math.sign(g.spread) === Math.sign(g.actSpread) ? 1 : 0)))),
  corrTotal: r3((() => { const a = gl.map((g) => g.simTotal), b = gl.map((g) => g.total), ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0; a.forEach((x, i) => { sab += (x - ma) * (b[i] - mb); saa += (x - ma) ** 2; sbb += (b[i] - mb) ** 2; }); return sab / Math.sqrt(saa * sbb); })()),
} : null;
// ---- winners: Brier score of the simulated home-win chance against who actually won.
// 0 is perfect, 0.25 is a coin flip. The betting line's implied chance is the bar to measure against.
const phi = (z) => { const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2); return z >= 0 ? (1 + y) / 2 : (1 - y) / 2; };
const wr = gameRows.filter((g) => g.homeScore != null && g.awayScore != null).map((g) => ({ ...g, y: g.homeScore > g.awayScore ? 1 : g.homeScore === g.awayScore ? 0.5 : 0, pLine: g.spread != null ? phi(-g.spread / 13.5) : null }));
const brier = (a, f) => mean(a.map((g) => (f(g) - g.y) ** 2));
const logloss = (a, f) => mean(a.map((g) => { const p = Math.min(0.99, Math.max(0.01, f(g))); return -(g.y * Math.log(p) + (1 - g.y) * Math.log(1 - p)); }));
const wl = wr.filter((g) => g.pLine != null), homeRate = mean(wr.map((g) => g.y)), wh = wr.filter((g) => g.hist);
const maeOf = (a, f) => mean(a.flatMap((g) => { const [h, x] = f(g); return [Math.abs(g.homeScore - h), Math.abs(g.awayScore - x)]; }));
const winners = wr.length ? {
  n: wr.length, brier: r3(brier(wr, (g) => g.pHome)), logLoss: r3(logloss(wr, (g) => g.pHome)), coinFlip: 0.25, homeRate: r3(homeRate), brierHomeRate: r3(brier(wr, () => homeRate)),
  wHist: WH, wLine: WL, wHistAlone: WHA, nHist: wh.length, brierHist: wh.length ? r3(brier(wh, (g) => phi((g.hist[0] - g.hist[1]) / 13.5))) : null,
  scoreMae: r3(maeOf(wr, (g) => [g.dist.h[0], g.dist.a[0]])), scoreMaeLine: wl.length ? r3(maeOf(wl, (g) => [g.total / 2 - g.spread / 2, g.total / 2 + g.spread / 2])) : null, scoreMaeHist: wh.length ? r3(maeOf(wh, (g) => g.hist)) : null,
  nLine: wl.length, brierSimLined: r3(brier(wl, (g) => g.pHome)), brierLine: r3(brier(wl, (g) => g.pLine)), logLossLine: r3(logloss(wl, (g) => g.pLine)),
  pickedWinner: r3(mean(wr.filter((g) => g.y !== 0.5 && g.pHome !== 0.5).map((g) => ((g.pHome > 0.5) === (g.y === 1) ? 1 : 0)))),
  reliability: [[0, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 1.01]].map(([lo, hi]) => { const a = wr.filter((g) => g.pHome >= lo && g.pHome < hi); return { lo, hi: Math.min(1, hi), n: a.length, sim: r3(mean(a.map((g) => g.pHome))), actual: r3(mean(a.map((g) => g.y))) }; }),
  scoreIn80: r3(mean(wr.flatMap((g) => [g.homeScore >= g.hR[0] && g.homeScore <= g.hR[1] ? 1 : 0, g.awayScore >= g.aR[0] && g.awayScore <= g.aR[1] ? 1 : 0]))),
  scoreBelow10: r3(mean(wr.flatMap((g) => [g.homeScore < g.hR[0] ? 1 : 0, g.awayScore < g.aR[0] ? 1 : 0]))), scoreAbove90: r3(mean(wr.flatMap((g) => [g.homeScore > g.hR[1] ? 1 : 0, g.awayScore > g.aR[1] ? 1 : 0]))),
} : null;
// ---- is the simulated spread the right width? z = typical miss measured in simulated standard
// deviations: 1.0 means the ranges are as wide as reality, above 1 too narrow, below 1 too wide.
const zOf = (pairs) => r3(Math.sqrt(mean(pairs.map(([act, [m, sd]]) => ((act - m) / sd) ** 2))));
const sdOf = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const tA = Object.values(teamAgg).filter((T) => T.na >= 4);
const realShare = Object.fromEntries(Object.entries(parseByTeam(await cached(tendencyUrl(SEASON)) || {})).map(([k, t]) => [k, t.go / Math.max(1, t.go + t.punt + t.fga)]));
const shareTeams = Object.entries(teamAgg).filter(([k]) => realShare[k] != null);
const spread = wr.length ? {
  zScore: zOf(wr.flatMap((g) => [[g.homeScore, g.dist.h], [g.awayScore, g.dist.a]])), zMargin: zOf(wr.map((g) => [g.homeScore - g.awayScore, g.dist.m])), zTotal: zOf(wr.map((g) => [g.homeScore + g.awayScore, g.dist.tot])),
  sdScoreSim: r3(mean(wr.flatMap((g) => [g.dist.h[1], g.dist.a[1]]))), sdMarginSim: r3(mean(wr.map((g) => g.dist.m[1]))),
  // how different teams are from each other: points per game, and the share of fourth downs they go for
  teamPtsSdSim: r3(sdOf(tA.map((T) => T.pts / T.g))), teamPtsSdReal: r3(sdOf(tA.map((T) => T.act / T.na))),
  // real team averages carry luck from a short season that the simulated averages do not; this is what the simulated teams would show with the same luck added
  teamPtsSdSimLuck: r3(Math.sqrt(sdOf(tA.map((T) => T.pts / T.g)) ** 2 + mean(wr.flatMap((g) => [g.dist.h[1] ** 2, g.dist.a[1] ** 2])) / mean(tA.map((T) => T.na)))),
  goShareSdSim: r3(sdOf(shareTeams.map(([, T]) => T.go / (T.go + T.punt + T.fga)))), goShareSdReal: r3(sdOf(shareTeams.map(([k]) => realShare[k]))),
} : null;
const perTeamGame = Object.fromEntries(Object.entries(rates).filter(([k]) => k !== 'n').map(([k, v]) => [k, r3(v / Math.max(1, rates.n))]));
// the same rates in real games this season (ESPN team totals), for the three ESPN publishes
const realTeams = Object.values(parseByTeam(await cached(tendencyUrl(SEASON), { fresh: true }) || {})), rg = realTeams.reduce((a, t) => a + t.games, 0);
const perTeamGameReal = rg ? { GO: r3(realTeams.reduce((a, t) => a + t.go, 0) / rg), PUNT: r3(realTeams.reduce((a, t) => a + t.punt, 0) / rg), FGA: r3(realTeams.reduce((a, t) => a + t.fga, 0) / rg) } : null;
// ---- Sleeper's own projection against the simulation's average, as predictions of the real score.
// miss = average absolute difference from the real score, in fantasy points. bias = real minus predicted.
const vsGrp = (rs) => {
  if (!rs.length) return null;
  const d = rs.map((r) => Math.abs(r.proj - r.act) - Math.abs(r.m - r.act)), md = mean(d);
  return { n: rs.length, sleeper: r3(mean(rs.map((r) => Math.abs(r.proj - r.act)))), sim: r3(mean(rs.map((r) => Math.abs(r.m - r.act)))), simMed: r3(mean(rs.map((r) => Math.abs(r.med - r.act)))),
    closer: r3(mean(rs.map((r) => (Math.abs(r.m - r.act) < Math.abs(r.proj - r.act) ? 1 : 0)))), biasSleeper: r3(mean(rs.map((r) => r.act - r.proj))), biasSim: r3(mean(rs.map((r) => r.act - r.m))),
    se: r3(Math.sqrt(mean(d.map((x) => (x - md) ** 2)) / Math.max(1, rs.length - 1))) };
};
const vs5 = vsRecs.filter((r) => r.proj >= 5);
const vsSleeper = vsRecs.length ? {
  min: VS_MIN, all: vsGrp(vsRecs), starters: vsGrp(vs5), bench: vsGrp(vsRecs.filter((r) => r.proj < 5)),
  pos: Object.fromEntries(['QB', 'RB', 'WR', 'TE'].map((k) => [k, vsGrp(vs5.filter((r) => r.pos === k))])),
  weeks: [...new Set(vs5.map((r) => r.w))].sort((a, b) => a - b).map((w) => ({ w, ...vsGrp(vs5.filter((r) => r.w === w)) })),
} : null;
if (vsSleeper) console.log(`vs Sleeper (5+): miss sleeper ${vsSleeper.starters.sleeper} sim ${vsSleeper.starters.sim} median ${vsSleeper.starters.simMed} closer ${vsSleeper.starters.closer} | all n=${vsSleeper.all.n}: ${vsSleeper.all.sleeper} vs ${vsSleeper.all.sim}`);
// ---- fantasy teams and matchups against what really happened
const ftGrp = (k) => { const a = ftRows.map((r) => r[k]); return a.length ? { in80: r3(mean(a.map((d) => d.in80))), in50: r3(mean(a.map((d) => d.in50))), below10: r3(mean(a.map((d) => d.lo))), above90: r3(mean(a.map((d) => d.hi))), z: r3(Math.sqrt(mean(ftRows.map((r) => ((r.act - r[k].m) / r[k].sd) ** 2)))), sd: r3(mean(a.map((d) => d.sd))), bias: r3(mean(ftRows.map((r) => r.act - r[k].m))), miss: r3(mean(ftRows.map((r) => Math.abs(r.act - r[k].m)))), pitHist: Array.from({ length: 10 }, (_, b) => r3(mean(a.map((d) => (Math.min(9, Math.floor(d.pit * 10)) === b ? 1 : 0))))) } : null; };
const fmB = (f) => r3(mean(fmRows.map((r) => (f(r) - r.y) ** 2)));
const fantasy = ftRows.length ? {
  teams: ftRows.length, starters: r3(mean(ftRows.map((r) => r.n))), slots: r3(mean(ftRows.map((r) => r.of))), sleeperMiss: r3(mean(ftRows.map((r) => Math.abs(r.act - r.sl)))), sleeperBias: r3(mean(ftRows.map((r) => r.act - r.sl))),
  joint: ftGrp('joint'), ind: ftGrp('ind'),
  matchups: fmRows.length ? { n: fmRows.length, brier: fmB((r) => r.p), brierInd: fmB((r) => r.pInd), brierSleeper: fmB((r) => phi(r.slDiff / r.sdd)), picked: r3(mean(fmRows.filter((r) => r.p !== 0.5).map((r) => ((r.p > 0.5) === (r.y === 1) ? 1 : 0)))), pickedSleeper: r3(mean(fmRows.filter((r) => r.slDiff !== 0).map((r) => ((r.slDiff > 0) === (r.y === 1) ? 1 : 0)))),
    zMargin: r3(Math.sqrt(mean(fmRows.map((r) => r.z ** 2)))), zMarginInd: r3(Math.sqrt(mean(fmRows.map((r) => r.zInd ** 2)))), sdMargin: r3(mean(fmRows.map((r) => r.sdd))), sdMarginInd: r3(mean(fmRows.map((r) => r.sdi))),
    reliability: [[0, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 1.01]].map(([lo, hi]) => { const a = fmRows.flatMap((r) => [{ p: r.p, y: r.y }, { p: 1 - r.p, y: 1 - r.y }]).filter((r) => r.p >= lo && r.p < hi); return { lo, hi: Math.min(1, hi), n: a.length, sim: r3(mean(a.map((r) => r.p))), actual: r3(mean(a.map((r) => r.y))) }; }) } : null,
} : null;
const corrOut = Object.keys(corrAgg).length ? (() => {
  const pairs = Object.entries(corrAgg).map(([k, o]) => { const [kind, a, b] = k.split(':'); return { kind, a, b, n: o.n, sim: r3(o.s / o.n), real: corrTargets ? (kind === 'opp' ? corrTargets.opp_team : corrTargets.same_team)?.[a]?.[b] ?? null : null }; });
  const w = pairs.filter((x) => x.real != null && x.n >= 30);
  return { pairs, rms: r3(Math.sqrt(mean(w.map((x) => (x.sim - x.real) ** 2)))), rmsSame: r3(Math.sqrt(mean(w.filter((x) => x.kind === 'same').map((x) => (x.sim - x.real) ** 2)))), rmsOpp: r3(Math.sqrt(mean(w.filter((x) => x.kind === 'opp').map((x) => (x.sim - x.real) ** 2)))), meanSame: r3(mean(w.filter((x) => x.kind === 'same').map((x) => x.sim))), realSame: r3(mean(w.filter((x) => x.kind === 'same').map((x) => x.real))), meanOpp: r3(mean(w.filter((x) => x.kind === 'opp').map((x) => x.sim))), realOpp: r3(mean(w.filter((x) => x.kind === 'opp').map((x) => x.real))) };
})() : null;
if (fantasy) {
  const j = fantasy.joint, i = fantasy.ind, m = fantasy.matchups;
  console.log(`\n== Fantasy teams == n=${fantasy.teams} (${fantasy.starters} of ${fantasy.slots} starters scored) | in 80%: ${j.in80} in 50%: ${j.in50} below/above: ${j.below10}/${j.above90} z ${j.z} sd ${j.sd} miss ${j.miss} bias ${j.bias} | players shuffled apart: in 80% ${i.in80} in 50% ${i.in50} z ${i.z} sd ${i.sd} | Sleeper miss ${fantasy.sleeperMiss} bias ${fantasy.sleeperBias}`);
  if (m) console.log(`fantasy matchups n=${m.n}: Brier ${m.brier} (shuffled ${m.brierInd}, Sleeper sums ${m.brierSleeper}, coin 0.25) picked ${m.picked} (Sleeper ${m.pickedSleeper}) | margin z ${m.zMargin} (shuffled ${m.zMarginInd}) sd ${m.sdMargin} vs ${m.sdMarginInd}`);
}
if (corrOut) {
  console.log(`player links: rms gap to real ${corrOut.rms} (same team ${corrOut.rmsSame}, opponents ${corrOut.rmsOpp}) | avg same-team sim ${corrOut.meanSame} real ${corrOut.realSame} | avg opponents sim ${corrOut.meanOpp} real ${corrOut.realOpp}`);
  const show = [['same', 'QB1', 'WR1'], ['same', 'QB1', 'WR2'], ['same', 'QB1', 'TE1'], ['same', 'QB1', 'RB1'], ['same', 'RB1', 'RB2'], ['same', 'WR1', 'WR2'], ['same', 'RB1', 'WR1'], ['opp', 'QB1', 'QB1'], ['opp', 'QB1', 'WR1'], ['opp', 'RB1', 'RB1'], ['opp', 'WR1', 'WR1'], ['opp', 'RB1', 'QB1']];
  console.log('  ' + show.map(([k, a, b]) => { const x = corrOut.pairs.find((q) => q.kind === k && ((q.a === a && q.b === b) || (q.a === b && q.b === a))); return x ? `${k === 'opp' ? 'vs ' : ''}${a}-${b} ${x.sim}/${x.real}` : ''; }).join(' | '));
}
const result = {
  tails, fantasy, corr: corrOut, vsSleeper, winners, spread, perTeamGame, perTeamGameReal, tend: TEND, equity: EQUITY, propW: PROPW, wHist: WH, wLine: WL,
  season: SEASON, from: FROM, to: TO, trials: TRIALS, k: K, at: new Date().toISOString(),
  players, props: { ...props, markets: props.markets.map((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' ? r3(v) : v]))), brier: r3(props.brier), leanRight: r3(props.leanRight), pOver: r3(props.pOver), near: r3(props.near) },
  games: gamesOut, availability: { n: avail.n, didNotPlay: r3(avail.dnp / Math.max(1, avail.n)), simulated: r3(avail.simSit / Math.max(1, avail.n)) },
  volModel: lastModel ? { curve: lastModel.curve, beta: lastModel.beta.map(r3), pairs: lastModel.pairs, persistence: r3(lastModel.persistence) } : null,
};
if (!process.argv.includes('--dry')) fs.writeFileSync(path.join(ROOT, 'data', 'evals', `backtest_${SEASON}.json`), JSON.stringify(result, null, 1));

// ------------------------------------------------------------------ print
const row = (name, g) => `${name.padEnd(18)} n=${String(g.n).padStart(4)}  inside 80% range: ${(g.in80 * 100).toFixed(1)}%  inside 50% range: ${(g.in50 * 100).toFixed(1)}%  below/above: ${(g.below10 * 100).toFixed(1)}/${(g.above90 * 100).toFixed(1)}%  pinball ${g.pinball.toFixed(3)}  bias ${g.bias >= 0 ? '+' : ''}${g.bias.toFixed(2)}  z ${g.z.toFixed(2)}`;
for (const v of VARIANTS) {
  console.log(`\n== Player scores vs simulated ranges (${v}) ==`);
  console.log(row('all', players[v].all));
  for (const [k, g] of Object.entries(players[v].pos)) console.log(row(k, g));
  for (const [k, g] of Object.entries(players[v].proj)) console.log(row(`proj ${k}`, g));
  for (const [k, g] of Object.entries(players[v].swing)) console.log(row(k, g));
  console.log('PIT deciles (flat = 0.10 each):', players[v].pitHist.map((x) => x.toFixed(3)).join(' '));
}
console.log('\n== Player props (closing lines) ==');
for (const m of result.props.markets) console.log(`${m.label.padEnd(24)} n=${String(m.n).padStart(4)}  line ${m.line.toFixed(1)}  sim median ${m.med.toFixed(1)}  bias ${m.bias >= 0 ? '+' : ''}${m.bias.toFixed(2)}  typical gap ${m.mae.toFixed(2)}  sim P(over) ${(m.pOver * 100).toFixed(0)}%  actually over ${m.wentOver == null ? '-' : (m.wentOver * 100).toFixed(0) + '%'}  actual inside sim 80%/50% range: ${m.in80 == null ? '-' : (m.in80 * 100).toFixed(0)}/${(m.in50 * 100).toFixed(0)}%`);
console.log(`yardage/volume props: n=${props.n}, played ${props.played}, sim P(over) avg ${(props.pOver * 100).toFixed(1)}%, lines actually went over ${(props.lineOverRate * 100).toFixed(1)}%, Brier ${props.brier?.toFixed(4)} (coin flip 0.2500), sim leans right ${(props.leanRight * 100).toFixed(1)}% of ${props.leans}`);
console.log('reliability:', props.reliability.map((b) => `[${b.lo}-${b.hi}) n=${b.n} sim ${b.sim} actual ${b.actual}`).join(' | '));
if (gamesOut) console.log(`\n== Games == n=${gamesOut.n}  avg total: sim ${gamesOut.simTotal} line ${gamesOut.lineTotal} actual ${gamesOut.actTotal} | total error vs actual: sim ${gamesOut.maeSimActual} line ${gamesOut.maeLineActual} | sim vs line ${gamesOut.maeSimLine} (corr ${gamesOut.corrTotal}) | spread error vs actual: sim ${gamesOut.spreadSimActual} line ${gamesOut.spreadLineActual} | winner: sim ${gamesOut.favSim} line ${gamesOut.favLine}`);
if (winners) {
  console.log(`blend hist ${WH} line ${WL}: Brier ${brier(wr, (g) => g.pHome).toFixed(4)} logloss ${logloss(wr, (g) => g.pHome).toFixed(4)} | team score MAE sim ${winners.scoreMae} line ${winners.scoreMaeLine} history ${winners.scoreMaeHist} | Brier history alone ${winners.brierHist} line ${winners.brierLine}`);
  console.log(`\n== Winners == n=${winners.n}  Brier: sim ${winners.brier} | coin flip 0.250 | always the home rate (${winners.homeRate}) ${winners.brierHomeRate} | games with a line (n=${winners.nLine}): sim ${winners.brierSimLined} vs betting line ${winners.brierLine} | log loss sim ${winners.logLoss} line ${winners.logLossLine} | sim favourite won ${(winners.pickedWinner * 100).toFixed(1)}%`);
  console.log('reliability (sim home-win chance -> how often home won):', winners.reliability.map((b) => `[${b.lo}-${b.hi}) n=${b.n} sim ${b.sim} actual ${b.actual}`).join(' | '));
  console.log(`real team scores inside the simulated 10th-90th percentile range: ${(winners.scoreIn80 * 100).toFixed(1)}% (below ${(winners.scoreBelow10 * 100).toFixed(1)}%, above ${(winners.scoreAbove90 * 100).toFixed(1)}%)`);
}
if (spread) console.log(`spread check (1.00 = as wide as reality, below 1 = too wide): team score z ${spread.zScore}, margin z ${spread.zMargin}, total z ${spread.zTotal} | sim sd: score ${spread.sdScoreSim}, margin ${spread.sdMarginSim} | between teams: points per game sd sim ${spread.teamPtsSdSim} real ${spread.teamPtsSdReal}; fourth-down try share sd sim ${spread.goShareSdSim} real ${spread.goShareSdReal}`);
console.log('per team per game (sim):', Object.entries(perTeamGame).map(([k, v]) => `${k} ${v}`).join('  '), '| real:', JSON.stringify(perTeamGameReal));
console.log(`\nAvailability: of ${avail.n} players projected for 5+, ${(100 * avail.dnp / avail.n).toFixed(1)}% did not play (simulated ${(100 * avail.simSit / avail.n).toFixed(1)}%)`);
console.log(`Volatility model: ${result.volModel.pairs} season pairs, year-to-year persistence r=${result.volModel.persistence}, betas ${result.volModel.beta.join(', ')}`);
console.log(JSON.stringify(result.volModel.curve));
