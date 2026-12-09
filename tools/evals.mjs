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
import { TC, NTC } from '../js/pbp.js';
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
  const espnToPid = matchAthletes(market.athletes, sleeperPlayers);
  const eqW = EQUITY ? equityFor(w) : null;
  const propLines = PROPW ? linesByPlayer(market.props, espnToPid) : null;
  const sleeperPts = new Map((proj || []).map((r) => [r.player_id, scorePts(r.stats)])); // Sleeper's own number, whatever the shares do
  for (const variant of VARIANTS) {
    const rows = (proj || []).filter((r) => r.team && POS.has(r.player?.position)).map((r) => {
      const pos = r.player.position, pts = scorePts(r.stats);
      const [kind, kk] = variant.split(':'), k = Number(kk) || K;
      return { pid: r.player_id, pos, name: `${r.player.first_name} ${r.player.last_name}`, team: r.team, s: r.stats || {}, cvT: kind === 'curve' ? targetCv(model, pos, pts, r.player_id, Number(kk) || 1) : 0,
        vol: kind === 'site' ? spreadMult(model, r.player_id, k) : kind === 'wide' ? k : 1, out: outProb(pos, null, 0, { known: true }) };
    });
    const out = runSim({ games, rows: applyProps(applyEquity(rows, eqW, { weight: EQUITY }), propLines, { weight: PROPW }), scoring, tend, forecasts: {}, trials: TRIALS, seed: 1000 + w * 7919 + Number(arg('seed', 0)) * 104729, vegasW: 0 });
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
      const m = mean(v), sdv = Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
      if (variant === MAIN && sp >= VS_MIN) vsRecs.push({ w, pos: p.pos, proj: sp, act, m, med: q(0.5) });
      if (scored) recs[variant].push({ w, pid: p.pid, name: p.name, pos: p.pos, team: p.team, hasProp: !!propLines?.get(p.pid), proj: sp, act, pit: below / v.length, q: [0.1, 0.25, 0.5, 0.75, 0.9].map(q), m, sd: sdv, mult: model.players.get(p.pid)?.mult ?? 1 });
    });
    if (variant !== MAIN) continue;
    const idxOf = new Map(); out.players.forEach((p, i) => { if (p.pid) idxOf.set(p.pid, i); });
    for (const pr of market.props) {
      const pid = espnToPid.get(pr.espn), i = pid ? idxOf.get(pid) : null; if (i == null) continue;
      const d = marketDist(out.hist, out.nAct, i, pr.market), a = actual.get(pid); if (!d) continue;
      const mk = MARKETS.find((x) => x.key === pr.market);
      const act = a ? mk.st.reduce((x, k) => x + (a[k] || 0), 0) : null;
      propRows.push({ w, pid, name: out.players[i].name, pos: out.players[i].pos, market: pr.market, line: pr.line, pOver: d.over(pr.line), med: d.quantile(0.5), mean: d.mean(), actual: act,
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
const mainKey = MAIN;
const labels = Object.fromEntries(MARKETS.map((m) => [m.key, m.label]));
if (arg('dumprecs', null)) fs.writeFileSync(arg('dumprecs'), JSON.stringify(recs[MAIN]));
const props = summarizeProps(propRows, labels);
if (arg('dumpprops', null)) fs.writeFileSync(arg('dumpprops'), JSON.stringify(propRows.map(({ w, pid, pos, market, line, med, mean: mn, actual }) => ({ w, pid, pos, market, line, med, mean: mn, actual }))));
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
const result = {
  vsSleeper, winners, spread, perTeamGame, perTeamGameReal, tend: TEND, equity: EQUITY, propW: PROPW, wHist: WH, wLine: WL,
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
