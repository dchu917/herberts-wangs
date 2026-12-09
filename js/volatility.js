// How wide each player's range of outcomes should be.
//
// What four seasons of game logs say (tools/evals.mjs prints the numbers):
//  1. Most of a player's week-to-week swing is explained by his position and how
//     much he scores. Low scorers swing far more, relative to their average, than
//     high scorers, and the relationship is close to a straight line in logs.
//  2. A player's own past swinginess barely carries over: across 424 pairs of
//     back-to-back seasons it explains about 1% of next season's. Ranking players
//     by last year's boom-or-bust record is mostly ranking noise.
//  3. A few traits carry over a little better: how much of his scoring comes from
//     touchdowns, yards per catch or touch, how steady his workload is, and catch
//     rate. Together they explain about 2%.
//
// The play-by-play engine already produces (1) on its own: a player's spread
// comes out of his touches, his touchdown share and his yards per touch. So each
// player keeps the engine's spread, nudged by the traits in (3) and (very
// lightly) by his own history. The nudge is fitted on season-to-next-season
// pairs, so it only moves as far as the evidence supports: about 0.93x to 1.08x.
// One global scale (SPREAD_K) then sets the overall width from the backtest.
// Pure module: no DOM, no network.

const POS = ['QB', 'RB', 'WR', 'TE'];
const mean = (a) => { let s = 0; for (const x of a) s += x; return a.length ? s / a.length : 0; };
const sd = (a) => { const m = mean(a); let v = 0; for (const x of a) v += (x - m) ** 2; return Math.sqrt(v / Math.max(1, a.length - 1)); };
const FEATS = ['lnR', 'zTd', 'zYd', 'zUse', 'zCatch'];
// Fitted offline on 2023-2026; used when there are too few season pairs to refit.
const FALLBACK_BETA = [0.023, 0.032, 0.014, 0.023, -0.018];

function ridge(X, y, lam) {
  const p = X[0].length, A = Array.from({ length: p }, () => new Float64Array(p + 1));
  for (let i = 0; i < X.length; i++) for (let a = 0; a < p; a++) { A[a][p] += X[i][a] * y[i]; for (let b = 0; b < p; b++) A[a][b] += X[i][a] * X[i][b]; }
  for (let a = 0; a < p; a++) A[a][a] += lam;
  for (let c = 0; c < p; c++) {
    let piv = c; for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < p; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= p; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((r, i) => r[p] / r[i]);
}

/** One season of weekly stat rows -> one record per player: average, swing and traits. */
function seasonRecords(weeks, scorePts) {
  const byPid = {};
  for (const rows of weeks) for (const r of rows || []) {
    const s = r.stats, pos = r.player?.position;
    if (!s?.gp || !POS.includes(pos)) continue;
    (byPid[r.player_id] ||= { pos, g: [] }).g.push({ snp: s.off_snp || 0, pts: scorePts(s), s });
  }
  const out = [];
  for (const [pid, p] of Object.entries(byPid)) {
    // only games in his normal role: a week on a snap count says nothing about a normal week
    const snaps = p.g.map((x) => x.snp).sort((a, b) => a - b), q75 = snaps[Math.floor(0.75 * (snaps.length - 1))] || 0;
    const g = q75 > 0 ? p.g.filter((x) => x.snp >= 0.6 * q75) : p.g;
    if (g.length < 4) continue;
    const pp = g.map((x) => x.pts), m = mean(pp);
    if (m < 4) continue;
    const S = (k) => g.reduce((a, x) => a + (x.s[k] || 0), 0);
    const tot = Math.max(1, pp.reduce((a, b) => a + b, 0));
    const use = g.map((x) => (p.pos === 'QB' ? (x.s.pass_att || 0) + (x.s.rush_att || 0) : (x.s.rec_tgt || 0) + (x.s.rush_att || 0)));
    out.push({
      pid, pos: p.pos, n: g.length, m, cv: sd(pp) / m,
      td: (S('pass_td') * 4 + (S('rush_td') + S('rec_td')) * 6) / tot,
      yd: p.pos === 'QB' ? S('pass_yd') / Math.max(1, S('pass_att')) : p.pos === 'RB' ? (S('rush_yd') + S('rec_yd')) / Math.max(1, S('rush_att') + S('rec')) : S('rec_yd') / Math.max(1, S('rec')),
      use: sd(use) / Math.max(0.1, mean(use)),
      catch: p.pos === 'QB' ? (S('rush_yd') * 0.1 + S('rush_td') * 6) / tot : p.pos === 'RB' ? (S('rec') + S('rec_yd') * 0.1) / tot : S('rec') / Math.max(1, S('rec_tgt')),
    });
  }
  return out.filter((r) => r.cv > 0);
}

/**
 * seasons: [{ wt, weeks: [rows of week 1, rows of week 2, ...] }], newest first.
 * scorePts: (stats) -> fantasy points under the league's scoring.
 * Returns { curve: { QB: {a, b}, ... }, beta, pairs, persistence, players: Map pid -> { mult, n, cv, typical } }.
 * The target spread for a player projected for m points is exp(a + b ln m) * mult.
 */
export function buildVolModel(seasons, scorePts) {
  const recs = seasons.map((s) => seasonRecords(s.weeks, scorePts));
  // 1. the curve: swing against average, per position, pooled over all seasons
  const curve = {};
  for (const pos of POS) {
    const f = recs.flat().filter((r) => r.pos === pos && r.n >= 7 && r.m >= 5);
    if (f.length < 12) continue;
    const xs = f.map((r) => Math.log(r.m)), ys = f.map((r) => Math.log(r.cv)), mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0; xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; });
    const b = sxx ? sxy / sxx : 0;
    curve[pos] = { a: my - b * mx, b, n: f.length };
  }
  // 2. each player-season against the curve, and traits scored against his position that season
  recs.forEach((rows) => {
    for (const pos of POS) {
      const c = curve[pos], all = rows.filter((r) => r.pos === pos), ref = all.filter((r) => r.n >= 7);
      for (const r of all) r.lnR = c ? Math.log(r.cv) - (c.a + c.b * Math.log(r.m)) : 0;
      for (const [k, z] of [['td', 'zTd'], ['yd', 'zYd'], ['use', 'zUse'], ['catch', 'zCatch']]) {
        const v = ref.map((r) => r[k]).filter(Number.isFinite), mu = mean(v), s = sd(v) || 1;
        for (const r of all) r[z] = ref.length >= 8 && Number.isFinite(r[k]) ? Math.max(-3, Math.min(3, (r[k] - mu) / s)) : 0;
      }
    }
  });
  const by = recs.map((rows) => new Map(rows.map((r) => [r.pid, r])));
  // 3. how much of each carries into the following season
  const pairs = [];
  for (let k = 1; k < by.length; k++) for (const [pid, prev] of by[k]) { const next = by[k - 1].get(pid); if (next && next.n >= 8 && prev.n >= 8) pairs.push({ prev, next }); }
  const beta = pairs.length >= 150 ? ridge(pairs.map((p) => FEATS.map((f) => p.prev[f])), pairs.map((p) => p.next.lnR), 20) : FALLBACK_BETA;
  let persistence = null;
  if (pairs.length >= 30) {
    const a = pairs.map((p) => p.prev.lnR), b = pairs.map((p) => p.next.lnR), ma = mean(a), mb = mean(b);
    let sab = 0, saa = 0, sbb = 0; a.forEach((x, i) => { sab += (x - ma) * (b[i] - mb); saa += (x - ma) ** 2; sbb += (b[i] - mb) ** 2; });
    persistence = sab / Math.sqrt(saa * sbb);
  }
  // 4. each player's nudge: recent seasons count more, few games count less
  const players = new Map();
  for (const pid of new Set(by.flatMap((m) => [...m.keys()]))) {
    let w = 0, games = 0, cv = null, m = null; const x = FEATS.map(() => 0);
    by.forEach((mp, k) => { const r = mp.get(pid); if (!r) return; const wk = r.n * seasons[k].wt; w += wk; games += r.n; cv ??= r.cv; m ??= r.m; FEATS.forEach((f, i) => { x[i] += r[f] * wk; }); });
    if (w < 3) continue;
    const rel = w / (w + 6);
    const ln = FEATS.reduce((a, f, i) => a + beta[i] * (x[i] / w) * rel, 0);
    const pos = by.find((mp) => mp.has(pid)).get(pid).pos, c = curve[pos];
    players.set(pid, { mult: Math.round(Math.min(1.2, Math.max(0.85, Math.exp(ln))) * 1000) / 1000, n: games, cv: Math.round(cv * 100) / 100, typical: c ? Math.round(Math.exp(c.a + c.b * Math.log(m)) * 100) / 100 : null });
  }
  return { curve, beta, pairs: pairs.length, persistence, players };
}

// One global scale on every player's spread, set from the backtest (tools/evals.mjs) over 2024-2026:
// about 9,200 player-games and 584 fantasy lineups that were really started. With 1.0 real scores fall
// inside the simulated 80% range 79.9% of the time (players) and 80.2% (fantasy teams), busts and booms
// happen as often as simulated (16.2% against 16.2%, 7.7% against 7.8%), and a typical miss is 1.00
// simulated standard deviations. The earlier 1.05 was set on 2026 alone; over three seasons it was
// too wide in the tails (81.3% and 82.8% in the 80% range, 8.3% booms simulated against 7.8% real).
export const SPREAD_K = 1.0;

/** How much wider (or narrower) than the engine's own spread a player should be: trait nudge x global scale. */
export const spreadMult = (model, pid, k = SPREAD_K) => (model?.players?.get(pid)?.mult ?? 1) * k;

/** The swing (sd / mean) real players at this position and scoring level have shown. For display and checks. */
export function typicalCv(model, pos, projPts) {
  const c = model?.curve?.[pos];
  if (!c || !(projPts >= 4)) return 0;
  return Math.exp(c.a + c.b * Math.log(Math.min(32, Math.max(4, projPts))));
}
/** Absolute target spread: curve x trait nudge. Tested in the backtest ("model") and found no better than spreadMult. */
export const targetCv = (model, pos, projPts, pid, k = 1) => typicalCv(model, pos, projPts) * (model?.players?.get(pid)?.mult ?? 1) * k;

/* ------------------------------------------------------------- injuries */
// Availability, measured from 2023-2026 snap counts of regulars (players on the field for 40%+ of snaps):
//   miss: chance a healthy regular misses his team's next game; stay: chance he is still out the game after.
export const AVAIL = {
  QB: { miss: 0.045, stay: 0.73 }, RB: { miss: 0.033, stay: 0.67 }, WR: { miss: 0.048, stay: 0.58 }, TE: { miss: 0.030, stay: 0.54 },
};
// Share of players with each game-status tag who end up inactive.
const STATUS_OUT = { questionable: 0.25, doubtful: 0.9, out: 1, ir: 1, 'injured reserve': 1, pup: 1, sus: 1, suspension: 1, na: 1, nfi: 1, dnr: 1, cov: 1 };
// What one week does to the next, measured on the same 2023-2026 regulars (tools: snap counts by game):
// the share who missed their next game after a normal game, after a game at under half their usual
// snaps (how the engine's "left early" games look), and the share limited again if they did play.
// A player who missed a game missed the next one too at the AVAIL.stay rate. For comparison, scoring
// "form" barely carries: a 10-point surprise is worth about 0.4 points the following week, so only
// availability is carried from week to week.
export const CARRY = {
  QB: { normal: 0.05, limited: 0.54, again: 0.31 },
  RB: { normal: 0.034, limited: 0.29, again: 0.32 },
  WR: { normal: 0.045, limited: 0.21, again: 0.36 },
  TE: { normal: 0.028, limited: 0.27, again: 0.18 },
};
const LONG_STAY = 0.85; // injured reserve and similar lists: most are still out a week later
/** [sits after a normal week, sits after sitting, sits after leaving early, leaves early again] for the next week of a world. */
export function carryProbs(pos, status, x = 1) {
  const c = CARRY[pos] || CARRY.WR, a = AVAIL[pos] || AVAIL.WR, long = /ir|reserve|pup|nfi|susp/.test(String(status || '').toLowerCase());
  return [Math.min(1, c.normal * x), long ? LONG_STAY : Math.min(1, a.stay * (x > 1 ? 1.1 : 1)), Math.min(1, c.limited * x), Math.min(1, c.again * x)];
}

/**
 * Chance a player is inactive for a game `ahead` weeks from now (0 = this week).
 * status: his current injury tag, if any. Projections are read as "if he plays".
 */
export function outProb(pos, status, ahead = 0, { known = false } = {}) {
  const a = AVAIL[pos] || AVAIL.WR, s = STATUS_OUT[String(status || '').toLowerCase()] ?? 0;
  if (known) return 0; // a past week: Sleeper's stored projection was final at kickoff, inactives already zeroed
  // new absences that build up between now and that game, some of them healed by then
  let fresh = 0; for (let j = 0; j < ahead; j++) fresh = fresh * a.stay + a.miss;
  if (ahead === 0) return Math.max(s, 0.015);
  const long = /ir|reserve|pup|nfi/.test(String(status || '').toLowerCase());
  const carry = long ? Math.max(0.5, 1 - 0.15 * ahead) : s * Math.pow(a.stay, ahead);
  return Math.min(1, carry + (1 - carry) * fresh);
}
