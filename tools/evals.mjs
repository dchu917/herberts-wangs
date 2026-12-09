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
import { buildVolModel, targetCv, spreadMult, outProb, SPREAD_K } from '../js/volatility.js';
import { loadWeekMarket, matchAthletes, summarizeProps, MEDIAN_MARKETS } from '../js/props.js';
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
const recs = Object.fromEntries(VARIANTS.map((v) => [v, []])), propRows = [], gameRows = [], avail = { n: 0, dnp: 0, simSit: 0 };
let lastModel = null;
for (let w = FROM; w <= TO; w++) {
  const t0 = Date.now();
  const [proj, market] = await Promise.all([cached(`${SLEEPER}/projections/nfl/${SEASON}/${w}?season_type=regular&${POSQ}`), loadWeekMarket(SEASON, w, (u) => cached(u), { props: true, closing: true })]);
  const actual = new Map((stats[`${SEASON}:${w}`] || []).filter((r) => r.stats?.gp).map((r) => [r.player_id, r.stats]));
  const model = volModelFor(w - 1); lastModel = model;
  const games = schedule.filter((g) => g.week === w).map((g) => ({ id: g.game_id, home: g.home, away: g.away, date: g.date }));
  const espnToPid = matchAthletes(market.athletes, sleeperPlayers);
  for (const variant of VARIANTS) {
    const rows = (proj || []).filter((r) => r.team && POS.has(r.player?.position)).map((r) => {
      const pos = r.player.position, pts = scorePts(r.stats);
      const [kind, kk] = variant.split(':'), k = Number(kk) || K;
      return { pid: r.player_id, pos, name: `${r.player.first_name} ${r.player.last_name}`, team: r.team, s: r.stats || {}, cvT: kind === 'curve' ? targetCv(model, pos, pts, r.player_id, Number(kk) || 1) : 0,
        vol: kind === 'site' ? spreadMult(model, r.player_id, k) : kind === 'wide' ? k : 1, out: outProb(pos, null, 0, { known: true }) };
    });
    const out = runSim({ games, rows, scoring, forecasts: {}, trials: TRIALS, seed: 1000 + w * 7919, vegasW: 0 });
    const N = out.trials;
    out.players.forEach((p, i) => {
      if (p.generic || !p.pid || p.projPts < 5) return;
      const a = actual.get(p.pid);
      if (variant === MAIN) { avail.n++; if (!a) avail.dnp++; let s = 0; for (let t = 0; t < N; t++) if (out.fl[i * N + t] === 1) s++; avail.simSit += s / N; }
      if (!a) return;
      const v = []; for (let t = 0; t < N; t++) if (out.fl[i * N + t] !== 1) v.push(out.pts[i * N + t]);
      v.sort((x, y) => x - y);
      const act = scorePts(a), q = (f) => v[Math.min(v.length - 1, Math.floor(f * (v.length - 1)))];
      let below = 0; while (below < v.length && v[below] < act) below++;
      const m = mean(v), sdv = Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
      recs[variant].push({ w, pid: p.pid, name: p.name, pos: p.pos, proj: p.projPts, act, pit: below / v.length, q: [0.1, 0.25, 0.5, 0.75, 0.9].map(q), m, sd: sdv, mult: model.players.get(p.pid)?.mult ?? 1 });
    });
    if (variant !== MAIN) continue;
    const idxOf = new Map(); out.players.forEach((p, i) => { if (p.pid) idxOf.set(p.pid, i); });
    for (const pr of market.props) {
      const pid = espnToPid.get(pr.espn), i = pid ? idxOf.get(pid) : null; if (i == null) continue;
      const d = marketDist(out.hist, out.nAct, i, pr.market), a = actual.get(pid); if (!d) continue;
      const mk = MARKETS.find((x) => x.key === pr.market);
      const act = a ? mk.st.reduce((x, k) => x + (a[k] || 0), 0) : null;
      propRows.push({ w, pid, name: out.players[i].name, pos: out.players[i].pos, market: pr.market, line: pr.line, pOver: d.over(pr.line), med: d.quantile(0.5), actual: act,
        in80: act == null ? null : act >= d.quantile(0.1) && act <= d.quantile(0.9) ? 1 : 0, in50: act == null ? null : act >= d.quantile(0.25) && act <= d.quantile(0.75) ? 1 : 0 });
    }
    out.games.forEach((g, gi) => {
      const ev = market.events.find((e) => e.home === g.home); if (!ev) return;
      const hs = out.gtc[gi * 2 * 12 + 5] / N, as = out.gtc[gi * 2 * 12 + 12 + 5] / N;
      gameRows.push({ w, home: g.home, away: g.away, simTotal: hs + as, simSpread: as - hs, total: ev.total, spread: ev.spread, actTotal: ev.homeScore != null ? ev.homeScore + ev.awayScore : null, actSpread: ev.homeScore != null ? ev.awayScore - ev.homeScore : null });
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
const props = summarizeProps(propRows, labels);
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
const result = {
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
console.log(`\nAvailability: of ${avail.n} players projected for 5+, ${(100 * avail.dnp / avail.n).toFixed(1)}% did not play (simulated ${(100 * avail.simSit / avail.n).toFixed(1)}%)`);
console.log(`Volatility model: ${result.volModel.pairs} season pairs, year-to-year persistence r=${result.volModel.persistence}, betas ${result.volModel.beta.join(', ')}`);
console.log(JSON.stringify(result.volModel.curve));
