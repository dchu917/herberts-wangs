// The simulation loop for one week, with no browser or Node dependencies, so the
// same code runs in the background worker (js/simworker.js) and in the offline
// evaluation tool (tools/evals.mjs).
// In:  { games, rows, scoring, forecasts: {gameId: {temp, wind, precip}}, trials, seed, vegasW }
// Out: every player's fantasy points in every trial, injury flags, stat histograms
//      for checking against player props, and each game's scores.
import * as P from './pbp.js';

const IX = Object.fromEntries(P.STAT_KEYS.map((k, i) => [k, i]));
// Stat lines sportsbooks post props on. Each is a histogram per player: bin = value - lo, clipped.
export const MARKETS = [
  { key: 'pass_yd', label: 'Passing yards', st: ['pass_yd'], lo: 0, n: 520, unit: 'yds' },
  { key: 'pass_cmp', label: 'Completions', st: ['pass_cmp'], lo: 0, n: 56, unit: '' },
  { key: 'pass_att', label: 'Pass attempts', st: ['pass_att'], lo: 0, n: 72, unit: '' },
  { key: 'pass_td', label: 'Passing TDs', st: ['pass_td'], lo: 0, n: 8, unit: '' },
  { key: 'pass_int', label: 'Interceptions', st: ['pass_int'], lo: 0, n: 6, unit: '' },
  { key: 'rush_yd', label: 'Rushing yards', st: ['rush_yd'], lo: -15, n: 270, unit: 'yds' },
  { key: 'rush_att', label: 'Carries', st: ['rush_att'], lo: 0, n: 46, unit: '' },
  { key: 'rec_yd', label: 'Receiving yards', st: ['rec_yd'], lo: -10, n: 270, unit: 'yds' },
  { key: 'rec', label: 'Receptions', st: ['rec'], lo: 0, n: 22, unit: '' },
  { key: 'td', label: 'Rush + receiving TDs', st: ['rush_td', 'rec_td'], lo: 0, n: 6, unit: '' },
  { key: 'rush_rec_yd', label: 'Rush + receiving yards', st: ['rush_yd', 'rec_yd'], lo: -15, n: 340, unit: 'yds' },
  { key: 'pass_rush_yd', label: 'Pass + rush yards', st: ['pass_yd', 'rush_yd'], lo: -15, n: 600, unit: 'yds' },
];
let o = 0;
for (const m of MARKETS) { m.off = o; o += m.n; m.ix = m.st.map((k) => IX[k]); }
export const HN = o; // histogram bins per player

/** Summary of one player's simulated distribution for a market: P(over line), median, mean. */
export function marketDist(hist, nAct, pi, key) {
  const m = MARKETS.find((x) => x.key === key), n = nAct[pi];
  if (!m || !n) return null;
  const h = hist.subarray(pi * HN + m.off, pi * HN + m.off + m.n);
  return {
    n, lo: m.lo, h,
    over: (line) => { let c = 0; for (let b = Math.max(0, Math.floor(line - m.lo) + 1); b < m.n; b++) c += h[b]; return c / n; },
    quantile: (q) => { let c = 0; const want = q * n; for (let b = 0; b < m.n; b++) { c += h[b]; if (c >= want) return b + m.lo; } return m.lo + m.n - 1; },
    mean: () => { let s = 0; for (let b = 0; b < m.n; b++) s += h[b] * (b + m.lo); return s / n; },
  };
}

// Tuning (the slow part) and playing (fast) are separate steps so that a later week can be tuned
// while the week before it is still being played.
export function prepare(m, post = () => {}) {
  const t0 = Date.now();
  const W = P.buildWeek(m.games, m.rows, m.scoring, m.tend || {});
  const nG = W.games.length;
  const priors = W.games.map((G) => P.weatherPrior(G.home, G.date, m.forecasts?.[G.id] || null));
  W.games.forEach((G, i) => {
    // tuned under the stadium's normal weather, so only an unusual forecast moves the averages
    P.calibrateGame(G, { wx: P.weatherPrior(G.home, G.date, null), vegasW: m.vegasW ?? 0 });
    G.injMode = m.injuries === false ? 1 : 2; G.exitX = m.exitX || 1;
    post({ type: 'progress', f: 0.6 * (i + 1) / nG, msg: `Tuning each game to the projections… ${i + 1}/${nG}` });
  });
  return { W, priors, calMs: Date.now() - t0 };
}

/**
 * Play every game m.trials times. With `prior` ({ pids, fl, N }: who sat or left early in each
 * trial of the previous week), trial i continues trial i of that week: a player who sat or was
 * hurt there starts this week with the matching chance of being inactive.
 */
export function play(prep, m, prior = null, post = () => {}) {
  const run = startPlay(prep, m, post);
  if (prior) run.setPrior(prior);
  run.advance(m.trials);
  return run.result();
}

/**
 * The same thing in steps, so a week can be played while the week before it is still going:
 * setPrior() once (its fl array may still be filling up), advance(to) as far as the prior is
 * known, result() at the end. Steps do not change the outcome: the random stream is the same.
 */
export function startPlay(prep, m, post = () => {}) {
  const { W, priors } = prep;
  const nG = W.games.length, N = m.trials, nP = W.players.length;
  let chain = [], prior = null, i = 0, ms = 0;
  const setPrior = (pr) => {
    if (prior || i > 0 || !pr || pr.N !== N) return;
    prior = pr;
    const row = new Map(pr.pids.map((pid, x) => [pid, x]));
    for (const G of W.games) for (const T of G.teams) for (const p of T.P) if (p.pid && p.carry && row.has(p.pid)) chain.push({ p, o: row.get(p.pid) * N });
  };
  const pts = new Float32Array(nP * N), sumSt = new Float64Array(nP * P.NS), fl = new Uint8Array(nP * N);
  const hist = new Uint16Array(nP * HN), nAct = new Uint32Array(nP);
  const gh = new Uint8Array(nG * N), ga = new Uint8Array(nG * N), gtc = new Float64Array(nG * 2 * P.NTC), gwx = new Float64Array(nG * 3);
  const maxNp = Math.max(1, ...W.games.map((G) => G.np));
  const st = new Float32Array(maxNp * P.NS), tc = new Float64Array(2 * P.NTC), gfl = new Uint8Array(maxNp);
  const R = P.makeRng(m.seed >>> 0), coef = W.coef, NS = P.NS;
  const advance = (to) => {
  const t0 = Date.now();
  for (to = Math.min(to, N); i < to; i++) {
    for (let c = 0; c < chain.length; c++) { const { p, o } = chain[c], f = prior.fl[o + i]; p.out = f === 1 ? p.carry[1] : f === 2 ? p.carry[2] : p.carry[0]; p.ex = f === 2 ? p.carry[3] : 0; }
    for (let gi = 0; gi < nG; gi++) {
      const G = W.games[gi];
      st.fill(0, 0, G.np * NS); tc.fill(0); gfl.fill(0, 0, G.np);
      const wx = P.sampleWeather(priors[gi], R);
      if (wx) { gwx[gi * 3] += wx.wind; gwx[gi * 3 + 1] += wx.temp; gwx[gi * 3 + 2] += wx.wet ? 1 : 0; }
      P.simGame(G, R, wx, st, tc, null, gfl);
      for (let p = 0; p < G.np; p++) {
        const g2 = G.gidx[p], b = p * NS; let f = 0;
        for (let j = 0; j < NS; j++) { const v = st[b + j]; if (v) { f += v * coef[j]; sumSt[g2 * NS + j] += v; } }
        pts[g2 * N + i] = f; fl[g2 * N + i] = gfl[p];
        if (gfl[p] !== 1) { // prop bets are void when a player is inactive
          nAct[g2]++;
          const hb = g2 * HN;
          for (let k = 0; k < MARKETS.length; k++) {
            const mk = MARKETS[k]; let v = 0;
            for (let x = 0; x < mk.ix.length; x++) v += st[b + mk.ix[x]];
            let bin = Math.round(v) - mk.lo; if (bin < 0) bin = 0; else if (bin >= mk.n) bin = mk.n - 1;
            hist[hb + mk.off + bin]++;
          }
        }
      }
      const o2 = gi * 2 * P.NTC;
      for (let j = 0; j < tc.length; j++) gtc[o2 + j] += tc[j];
      gh[gi * N + i] = Math.min(255, tc[P.TC.PTS]); ga[gi * N + i] = Math.min(255, tc[P.NTC + P.TC.PTS]);
    }
    if (i % 250 === 249) post({ type: 'progress', f: 0.6 + 0.4 * (i + 1) / N, msg: `Playing the games… ${(i + 1).toLocaleString()} of ${N.toLocaleString()}` });
  }
  ms += Date.now() - t0;
  return i;
  };
  // who sat (1) or left early (2) in trials [a, b), one row per player: what the next week needs
  const flags = (a, b) => { const out = new Uint8Array(nP * (b - a)); for (let p = 0; p < nP; p++) out.set(fl.subarray(p * N + a, p * N + b), p * (b - a)); return out; };
  const result = () => {
  const games = W.games.map((G) => ({ id: G.id, home: G.home, away: G.away, date: G.date, vegas: G.vegas, knobs: P.exportKnobs(G) }));
  return { players: W.players.map(({ proj, ...p }) => p), games, coef: W.coef, priors, trials: N, pts, sumSt, fl, hist, nAct, gh, ga, gtc, gwx, chained: chain.length, calMs: prep.calMs, ms: prep.calMs + ms };
  };
  return { setPrior, advance, flags, result, pids: W.players.map((p) => p.pid || null), get done() { return i; } };
}

export function runSim(m, post = () => {}) { return play(prepare(m, post), m, m.prior || null, post); }
