// Play-by-play NFL game simulator.
// Pure module: no DOM, no network. It also runs in Node for calibration tests.
//
// Each NFL game is played snap by snap: down, distance, field position, clock,
// score and timeouts are tracked, and play calling reacts to all of them.
// Player usage comes from Sleeper's per-stat projections (pass attempts,
// targets, carries, yards per touch, touchdowns), and a short calibration
// pass tunes each game so the simulated averages land on those projections.

export const STAT_KEYS = ['pass_att', 'pass_cmp', 'pass_yd', 'pass_td', 'pass_int', 'rush_att', 'rush_yd', 'rush_td', 'rec_tgt', 'rec', 'rec_yd', 'rec_td', 'fum_lost'];
export const NS = STAT_KEYS.length;
const PA = 0, PC = 1, PY = 2, PTD = 3, INT = 4, RA = 5, RY = 6, RTD = 7, TGT = 8, REC = 9, RECY = 10, RECTD = 11, FUML = 12;

// Team counters (per team, per game)
// GO: fourth-down tries, SPIKE: clock-stopping spikes, TMO: timeouts the offense called to stop the clock
export const TC = { DROP: 0, SACK: 1, SCR: 2, RUN: 3, KNEEL: 4, PTS: 5, FGA: 6, PUNT: 7, TDP: 8, TDR: 9, PLAYS: 10, TOP: 11, GO: 12, SPIKE: 13, TMO: 14 };
export const NTC = 15;
const SPIKE_T = 32; // spikes happen inside about half a minute

// Global variance settings. Tuned offline so simulated player-to-player
// correlations match the empirical role correlations (QB1–WR1 etc.).
export const PARAMS = {
  // How much of a game's swing is one team's own and how much both offenses share. Moving part of it
  // from the teams to the game (was 0.10 / 0.06 / 0.02) brought opposing players' links closer to real
  // games (quarterback against quarterback 0.14 to 0.16, real 0.15) and improved the range score, fantasy
  // matchup Brier and winner Brier on 2024-2026 (four seeds; see tools/evals.mjs --params).
  sigPassEff: 0.087, // team passing efficiency shock (per game)
  sigRushEff: 0.035, // team rushing efficiency shock
  sigGame: 0.05,     // shared game environment (both offenses)
  sigTgt: 0.20,      // game-to-game target share noise
  sigCarry: 0.60,    // game-to-game carry share noise
  sigAcc: 0.03,      // QB accuracy shock (completion %)
  sigPlan: 0.25,     // game-plan pass-rate shock (logit)
  // Chance a regular leaves a game early or is unexpectedly limited. Measured from 2023-2026 snap
  // counts: games where a regular played under 60% of his usual share without warning.
  exit: { QB: 0.03, RB: 0.045, WR: 0.05, TE: 0.045 },
  exitShape: 1.4,    // exits skew early: the average exit leaves about 40% of a normal workload
  scriptK: 0.012,    // how hard play calling leans on the score all game
  lateK: 0.5,        // strength of late-game catch-up / clock-killing play calling
  cvRecWR: 0.85, cvRecTE: 0.78, cvRecRB: 0.92, cvRush: 0.74,
  // Weather. wxOneSided 1: a forecast only counts where it is worse than the stadium's normal (windier,
  // colder, wetter); a calm or mild forecast leaves the normal in place. Projections already assume normal
  // conditions, and counting calm days as a boost made outdoor players run high. With archived game-day
  // forecasts over 2024-2026 (tools/evals.mjs --weather forecast), this beat no weather (average miss
  // 5.473 to 5.467) and the two-way forecast (5.482). wxWind scales the wind penalties: stronger values
  // helped windy games but did not hold up on a held-out season, so it stays 1.
  wxWind: 1, wxOneSided: 1,
};

/* ------------------------------------------------------------------ rng */
export function makeRng(seed = 1) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let spare = null;
  const normal = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let a, b, r;
    do { a = u() * 2 - 1; b = u() * 2 - 1; r = a * a + b * b; } while (r >= 1 || r === 0);
    const m = Math.sqrt(-2 * Math.log(r) / r);
    spare = b * m; return a * m;
  };
  return { u, normal };
}
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const lnS = (cv) => Math.sqrt(Math.log(1 + cv * cv));

/* ------------------------------------------------------------- stadiums */
// dome: roof closed or fixed. Outdoor stadiums carry a rough December prior
// (temperature °F, wind mph, chance of precipitation) used when no forecast
// is available.
export const STADIUMS = {
  ARI: { dome: true }, ATL: { dome: true }, DAL: { dome: true }, DET: { dome: true }, HOU: { dome: true }, IND: { dome: true },
  LV: { dome: true }, LAR: { dome: true }, LAC: { dome: true }, MIN: { dome: true }, NO: { dome: true },
  BAL: { lat: 39.28, lon: -76.62, t: 39, w: 9, p: 0.30 }, BUF: { lat: 42.77, lon: -78.79, t: 33, w: 12, p: 0.50 },
  CAR: { lat: 35.23, lon: -80.85, t: 46, w: 7, p: 0.30 }, CHI: { lat: 41.86, lon: -87.62, t: 32, w: 11, p: 0.35 },
  CIN: { lat: 39.10, lon: -84.52, t: 38, w: 9, p: 0.38 }, CLE: { lat: 41.51, lon: -81.70, t: 34, w: 12, p: 0.45 },
  DEN: { lat: 39.74, lon: -105.02, t: 36, w: 8, p: 0.15 }, GB: { lat: 44.50, lon: -88.06, t: 26, w: 10, p: 0.30 },
  JAX: { lat: 30.32, lon: -81.64, t: 58, w: 8, p: 0.25 }, KC: { lat: 39.05, lon: -94.48, t: 36, w: 10, p: 0.22 },
  MIA: { lat: 25.96, lon: -80.24, t: 72, w: 10, p: 0.25 }, NE: { lat: 42.09, lon: -71.26, t: 35, w: 10, p: 0.35 },
  NYG: { lat: 40.81, lon: -74.07, t: 38, w: 10, p: 0.35 }, NYJ: { lat: 40.81, lon: -74.07, t: 38, w: 10, p: 0.35 },
  PHI: { lat: 39.90, lon: -75.17, t: 39, w: 10, p: 0.33 }, PIT: { lat: 40.45, lon: -80.02, t: 35, w: 9, p: 0.42 },
  SF: { lat: 37.40, lon: -121.97, t: 52, w: 7, p: 0.30 }, SEA: { lat: 47.60, lon: -122.33, t: 42, w: 8, p: 0.55 },
  TB: { lat: 27.98, lon: -82.50, t: 65, w: 8, p: 0.20 }, TEN: { lat: 36.17, lon: -86.77, t: 43, w: 8, p: 0.38 },
  WAS: { lat: 38.91, lon: -76.86, t: 40, w: 9, p: 0.30 },
};
const MONTH_WARMTH = { 8: 30, 9: 26, 10: 16, 11: 7, 12: 0, 1: -3, 2: -1 };

/** Weather prior for a game: forecast if given, else the stadium's seasonal normal. */
export function weatherPrior(home, dateStr, forecast) {
  const st = STADIUMS[home];
  if (!st || st.dome) return { dome: true, src: 'Indoors' };
  const month = Number((dateStr || '').slice(5, 7)) || 12;
  const nT = st.t + (MONTH_WARMTH[month] ?? 0);
  if (forecast && PARAMS.wxOneSided) {
    const windy = forecast.wind > st.w, cold = forecast.temp < nT, wet = forecast.precip > st.p;
    if (!windy && !cold && !wet) return { dome: false, temp: nT, wind: st.w, precip: st.p, src: 'Seasonal normal (forecast is milder)', sdT: 9, sdW: 5 };
    return { dome: false, temp: cold ? forecast.temp : nT, wind: windy ? forecast.wind : st.w, precip: wet ? forecast.precip : st.p, src: 'Forecast', sdT: cold ? 4 : 9, sdW: windy ? 3.5 : 5 };
  }
  if (forecast) return { dome: false, temp: forecast.temp, wind: forecast.wind, precip: forecast.precip, src: 'Forecast', sdT: 4, sdW: 3.5 };
  return { dome: false, temp: nT, wind: st.w, precip: st.p, src: 'Seasonal normal', sdT: 9, sdW: 5 };
}
/** One weather draw for one simulated game. */
export function sampleWeather(prior, R) {
  if (!prior || prior.dome) return null;
  const wind = Math.max(0, prior.wind + R.normal() * prior.sdW);
  const temp = prior.temp + R.normal() * prior.sdT;
  const wet = R.u() < prior.precip * 0.5; // steady rain or snow, not a passing shower
  return { wind, temp, wet };
}

/* --------------------------------------------------------- model set-up */
const GENERIC_QB = { pass_att: 32, pass_cmp: 20.4, pass_yd: 222, pass_td: 1.3, pass_int: 0.8, pass_sack: 2.4, rush_att: 3, rush_yd: 12, rush_td: 0.1, fum_lost: 0.15 };

function buildTeam(abbr, rows) {
  const P = [];
  const add = (pid, pos, name, s, generic = false) => { P.push({ pid, pos, name, s, generic }); return P.length - 1; };
  const n = (v) => (Number.isFinite(v) ? v : 0);
  // Quarterbacks: usually one. When Sleeper splits the projection between two
  // (an undecided starter), each simulated game picks one of them to play it all.
  const qbRows = rows.filter((r) => r.pos === 'QB' && n(r.s.pass_att) >= 1.5).sort((a, b) => n(b.s.pass_att) - n(a.s.pass_att));
  const qbRow = qbRows[0];
  const sumQ = (key) => qbRows.reduce((a, r) => a + n(r.s[key]), 0);
  const qbs = qbRows.length ? qbRows.map((r) => ({ li: add(r.pid, 'QB', r.name, r.s), share: n(r.s.pass_att) / sumQ('pass_att') })) : [{ li: add(null, 'QB', `${abbr} QB`, GENERIC_QB, true), share: 1 }];
  const qb = qbs[0].li;
  const qs = qbRows.length ? { pass_att: sumQ('pass_att'), pass_sack: sumQ('pass_sack'), pass_int: sumQ('pass_int'), pass_yd: sumQ('pass_yd'), pass_td: sumQ('pass_td'), rush_att: sumQ('rush_att'), rush_yd: sumQ('rush_yd'), rush_td: sumQ('rush_td') } : GENERIC_QB;
  const tPA = Math.max(18, n(qs.pass_att));
  const tSack = n(qs.pass_sack) || tPA * 0.07;
  const tInt = n(qs.pass_int) || tPA * 0.024;

  const rec = [];
  for (const r of rows) {
    if (n(r.s.rec_tgt) < 0.2 || r.pos === 'QB') continue;
    const tgt = n(r.s.rec_tgt), rc = Math.min(tgt, n(r.s.rec));
    rec.push({ i: add(r.pid, r.pos, r.name, r.s), tgt, cr: clamp(rc / tgt || 0.62, 0.3, 0.93), ypr: clamp(n(r.s.rec_yd) / (rc || 1) || 10, 3, 24), td: n(r.s.rec_td), fl: n(r.s.fum_lost) });
  }
  // Sleeper's QB line and his receivers' lines rarely add up exactly. Meet in
  // the middle so neither side carries the whole mismatch.
  if (qbRow && rec.length) {
    const recYd = rec.reduce((a, r) => a + r.ypr * r.tgt * r.cr, 0), recTd = rec.reduce((a, r) => a + r.td, 0);
    const yB = clamp(Math.sqrt(n(qs.pass_yd) / (recYd || 1)) || 1, 0.9, 1.1), tB = clamp(Math.sqrt(n(qs.pass_td) / (recTd || 1)) || 1, 0.8, 1.25);
    for (const r of rec) { r.ypr *= yB; r.td *= tB; }
  }
  let sumT = rec.reduce((a, r) => a + r.tgt, 0);
  if (sumT < tPA * 0.8) { // projections missing for part of the offense: add a filler target
    const tgt = tPA * 0.95 - sumT;
    rec.push({ i: add(null, 'WR', `${abbr} other receivers`, { rec_tgt: tgt, rec: tgt * 0.62, rec_yd: tgt * 0.62 * 10.5, rec_td: tgt * 0.04 }, true), tgt, cr: 0.62, ypr: 10.5, td: tgt * 0.04, fl: 0 });
    sumT += tgt;
  }
  const pUnt = clamp(1 - sumT / tPA, 0.015, 0.12);

  const rush = [];
  let qbRush = null;
  for (const r of rows) {
    if (n(r.s.rush_att) < 0.2) continue;
    if (r.pos === 'QB') continue;
    let i = P.findIndex((p) => p.pid === r.pid);
    if (i < 0) i = add(r.pid, r.pos, r.name, r.s);
    const att = n(r.s.rush_att);
    rush.push({ i, att, ypc: clamp(n(r.s.rush_yd) / att || 4.2, 1.5, 9), td: n(r.s.rush_td), fl: n(r.s.fum_lost) });
  }
  let sumR = rush.reduce((a, r) => a + r.att, 0);
  if (sumR < 14) {
    const att = 22 - sumR;
    rush.push({ i: add(null, 'RB', `${abbr} other rushers`, { rush_att: att, rush_yd: att * 4.1, rush_td: att * 0.03 }, true), att, ypc: 4.1, td: att * 0.03, fl: 0 });
    sumR += att;
  }
  const qbAtt = n(qs.rush_att);
  const qbYpc = clamp(n(qs.rush_yd) / (qbAtt || 1) || 4, 1, 9);
  // About half of a QB's projected runs are scrambles on called passes.
  const tScr = qbAtt * 0.5;
  qbRush = { i: qb, att: Math.max(0.05, qbAtt * 0.42), ypc: qbYpc, td: n(qs.rush_td), fl: 0 };
  rush.push(qbRush);
  const tRA = sumR + qbAtt;
  const drop = tPA + tSack + tScr;
  // who takes over if the quarterback is out: the other half of a split, else an unnamed backup
  const bk = qbs.length > 1 ? qbs[1].li : add(null, 'QB', `${abbr} backup QB`, {}, true);

  return {
    abbr, P, qb, bk, qbs, rec, rush, qbRushIdx: rush.length - 1, tQbRushYd: n(qs.rush_yd),
    tPA, tSack, tInt, tRA, tScr, tQbRush: qbAtt, qbYpc,
    tRecTD: rec.reduce((a, r) => a + r.td, 0), tRushTD: rush.reduce((a, r) => a + r.td, 0),
    tPlays: drop + (tRA - tScr),
    baseLogit: logit(clamp(drop / (drop + tRA - tScr), 0.3, 0.8)),
    pSack: clamp(tSack / drop, 0.02, 0.14), pScr: clamp(tScr / drop, 0, 0.2), pUnt, pInt: clamp(tInt / tPA, 0.005, 0.06),
    // calibrated knobs
    k: { sustain: 1, passBias: 0, glBias: 0, rzEff: 1, intM: 1, sackM: 1, qbYm: 1,
      wT: rec.map((r) => r.tgt), cm: rec.map(() => 1), ymT: rec.map(() => 1), rzT: rec.map(() => 1),
      wR: rush.map((r) => r.att), ymR: rush.map(() => 1), rzR: rush.map(() => 1) },
  };
}

/**
 * Build the week's games.
 * games: [{id, home, away, date, vegas?: [homePts, awayPts], vegasW?}] (vegas: the outside scoring target,
 *   a blend of the team's own history and the betting line; vegasW: how far to move toward it)
 * rows: [{pid, pos, name, team, s: projected stats, vol?: how swingy the player
 *        has been relative to similar players (1 = typical), cvT?: the spread his
 *        fantasy score should have (sd / mean), out?: chance he is inactive}]
 */
// tend: optional { TEAM: { go } } — how much more or less often than the league a team goes for it on
// fourth down when it has a choice (1 = league average; see js/tendencies.js)
export function buildWeek(games, rows, scoring = {}, tend = {}) {
  const byTeam = {};
  for (const r of rows) (byTeam[r.team] ||= []).push(r);
  const coef = STAT_KEYS.map((k) => scoring[k] || 0);
  const volBy = new Map(rows.filter((r) => r.vol && r.vol !== 1).map((r) => [r.pid, r.vol]));
  const cvBy = new Map(rows.filter((r) => r.cvT > 0).map((r) => [r.pid, r.cvT]));
  const outBy = new Map(rows.filter((r) => r.out > 0).map((r) => [r.pid, Math.min(1, r.out)]));
  // carry: [sits after a normal week, after sitting, after leaving early, leaves early again] (see volatility.js)
  const carryBy = new Map(rows.filter((r) => r.carry).map((r) => [r.pid, r.carry]));
  const out = [];
  const players = []; // global list
  for (const g of games) {
    const home = buildTeam(g.home, byTeam[g.home] || []), away = buildTeam(g.away, byTeam[g.away] || []);
    home.goX = clamp(tend?.[g.home]?.go || 1, 0.4, 2.2); away.goX = clamp(tend?.[g.away]?.go || 1, 0.4, 2.2);
    const G = { id: g.id, home: g.home, away: g.away, date: g.date, teams: [home, away], tempo: 1, np: home.P.length + away.P.length, off: [0, home.P.length], calibrated: false,
      coef, vegas: g.vegas || null, vegasW: g.vegasW ?? null, vegasFit: null,
      // 0: players can leave a game early (used while tuning); 1: nobody gets hurt; 2: also pre-game inactives
      injMode: 0 };
    for (const T of [home, away]) {
      T.P.forEach((p) => { p.vol = p.pid ? volBy.get(p.pid) ?? 1 : 1; p.cvT = p.pid ? cvBy.get(p.pid) ?? 0 : 0; p.out = p.pid ? outBy.get(p.pid) ?? 0 : 0; p.carry = p.pid ? carryBy.get(p.pid) || null : null; p.ex = 0; });
      T.vs = new Float64Array(T.P.length);          // extra game-to-game "form" spread for volatile players
      T.vd = new Float64Array(T.P.length).fill(1);  // damping of built-in spread for steady players
      T.tdScale = 1;
    }
    G.gidx = new Int32Array(G.np);
    [home, away].forEach((T, ti) => T.P.forEach((p, li) => {
      const projPts = STAT_KEYS.reduce((a, k, j) => a + (p.s[k] || 0) * coef[j], 0);
      G.gidx[G.off[ti] + li] = players.length;
      players.push({ pid: p.pid, name: p.name, pos: p.pos, team: T.abbr, opp: ti ? g.home : g.away, game: g.id, generic: p.generic, proj: p.s, projPts });
    }));
    out.push(G);
  }
  return { games: out, players, coef };
}

/* -------------------------------------------------------------- the game */
const S_WR = lnS(PARAMS.cvRecWR), S_TE = lnS(PARAMS.cvRecTE), S_RB = lnS(PARAMS.cvRecRB), S_RUSH = lnS(PARAMS.cvRush);
const recS = (pos) => (pos === 'RB' ? S_RB : pos === 'TE' ? S_TE : S_WR);

function pick(w, n, total, r) {
  let x = r * total;
  for (let i = 0; i < n; i++) { x -= w[i]; if (x < 0) return i; }
  return n - 1;
}

/**
 * Simulate one game. st: Float32Array(G.np * NS) zeroed by the caller.
 * tc: Float64Array(2 * NTC) zeroed by the caller. wx: weather draw or null.
 * log: optional array that receives a readable play-by-play.
 * fl: optional Uint8Array(G.np), zeroed by the caller: 1 = inactive, 2 = left the game early.
 */
export function simGame(G, R, wx, st, tc, log, fl) {
  const T = G.teams, mode = G.injMode || 0;
  const events = []; // players leaving mid-game, in time order
  const env = Math.exp(R.normal() * PARAMS.sigGame - PARAMS.sigGame * PARAMS.sigGame / 2);
  // weather effects (none indoors or in mild conditions)
  let wCmp = 0, wYd = 1, wPass = 0, wFum = 1, wInt = 1, wFg = 0;
  if (wx) {
    const wind = Math.max(0, wx.wind - 12) * PARAMS.wxWind;
    wCmp = -0.0025 * wind - (wx.wet ? 0.02 : 0) - (wx.temp < 25 ? 0.01 : 0);
    wYd = 1 - 0.004 * wind - (wx.wet ? 0.025 : 0);
    wPass = -0.012 * wind - (wx.wet ? 0.1 : 0);
    wFum = wx.wet ? 1.35 : 1;
    wInt = 1 + 0.01 * wind;
    wFg = 0.012 * Math.max(0, wx.wind - 10) * PARAMS.wxWind + (wx.wet ? 0.02 : 0);
  }
  // per-game team draws
  const tm = [0, 1].map((ti) => {
    const t = T[ti], k = t.k;
    const nr = t.rec.length, nu = t.rush.length;
    const wT = new Float64Array(nr), wTz = new Float64Array(nr), wR = new Float64Array(nu), wRz = new Float64Array(nu);
    let sT = 0, sTz = 0, sR = 0, sRz = 0;
    let qb = t.qb;
    if (t.qbs.length > 1) { let u = R.u(); for (const q of t.qbs) { u -= q.share; if (u < 0) { qb = q.li; break; } } }
    // player "form" for this game: a volatile player's good and bad days are further apart
    const vs = t.vs, vd = t.vd, form = new Float64Array(t.P.length).fill(1);
    for (let i = 0; i < form.length; i++) if (vs[i] > 0) form[i] = Math.exp(R.normal() * vs[i] - vs[i] * vs[i] / 2);
    for (let i = 0; i < nr; i++) { const li = t.rec[i].i, z = Math.exp(R.normal() * PARAMS.sigTgt * vd[li]) * form[li]; wT[i] = k.wT[i] * z; wTz[i] = wT[i] * k.rzT[i]; sT += wT[i]; sTz += wTz[i]; }
    for (let i = 0; i < nu; i++) { const li = t.rush[i].i, z = i === t.qbRushIdx ? form[qb] : Math.exp(R.normal() * PARAMS.sigCarry * vd[li]) * form[li]; wR[i] = k.wR[i] * z; wRz[i] = wR[i] * k.rzR[i]; sR += wR[i]; sRz += wRz[i]; }
    // injuries: pre-game inactives (mode 2) and players who leave early (modes 0 and 2)
    const exitAt = new Float32Array(t.P.length).fill(1e9), off = G.off[ti];
    let qbOut = false;
    for (let i = 0; i < t.P.length; i++) {
      const p = t.P[i]; if (!p.pid || (p.pos === 'QB' && i !== qb)) continue;
      if (mode === 2 && p.out > 0 && R.u() < p.out) { exitAt[i] = -1; if (fl) fl[off + i] = 1; if (i === qb) qbOut = true; continue; }
      if (mode !== 1 && R.u() < (p.ex || (PARAMS.exit[p.pos] || 0) * (G.exitX || 1))) {
        exitAt[i] = Math.pow(R.u(), PARAMS.exitShape) * 3600; if (fl) fl[off + i] = 2;
        events.push({ at: exitAt[i], ti, li: i });
      }
    }
    // An inactive player gets no work. The next man up at his position takes over half of his targets
    // (60% of his carries); the rest is absorbed by the whole offense in proportion to each player's share.
    const nextUp = (list, base, i, skip) => {
      const pos = t.P[list[i].i].pos; let j = -1;
      for (let x = 0; x < list.length; x++) if (x !== i && x !== skip && exitAt[list[x].i] >= 0 && t.P[list[x].i].pos === pos && base[x] < base[i] && (j < 0 || base[x] > base[j])) j = x;
      return j;
    };
    for (let i = 0; i < nr; i++) if (exitAt[t.rec[i].i] < 0) {
      const j = nextUp(t.rec, k.wT, i, -1), g = j >= 0 ? 0.5 : 0;
      if (j >= 0) { wT[j] += g * wT[i]; wTz[j] += g * wTz[i]; }
      sT -= (1 - g) * wT[i]; sTz -= (1 - g) * wTz[i]; wT[i] = 0; wTz[i] = 0;
    }
    for (let i = 0; i < nu; i++) if (i !== t.qbRushIdx && exitAt[t.rush[i].i] < 0) {
      const j = nextUp(t.rush, k.wR, i, t.qbRushIdx), g = j >= 0 ? 0.6 : 0;
      if (j >= 0) { wR[j] += g * wR[i]; wRz[j] += g * wRz[i]; }
      sR -= (1 - g) * wR[i]; sRz -= (1 - g) * wRz[i]; wR[i] = 0; wRz[i] = 0;
    }
    if (!(sT > 1e-9)) { for (let i = 0; i < nr; i++) { wT[i] = wTz[i] = 1; } sT = sTz = nr; }
    if (!(sR > 1e-9)) { for (let i = 0; i < nu; i++) { wR[i] = wRz[i] = 1; } sR = sRz = nu; }
    return {
      t, k, qb, wT, wTz, wR, wRz, sT, sTz, sR, sRz, exitAt, form, vd, qf: form[qb], qAcc: 0.06 * Math.log(form[qb]), qbOut, intX: 1, scrX: 1,
      passEff: Math.exp(R.normal() * PARAMS.sigPassEff - PARAMS.sigPassEff ** 2 / 2),
      rushEff: Math.exp(R.normal() * PARAMS.sigRushEff - PARAMS.sigRushEff ** 2 / 2),
      acc: R.normal() * PARAMS.sigAcc, plan: R.normal() * PARAMS.sigPlan,
      off: G.off[ti],
    };
  });

  // a backup quarterback: less accurate, shorter completions, more interceptions, and only a generic run threat
  const swapQb = (A) => {
    const tt = A.t, other = tt.qbs.length > 1 ? tt.qbs.find((x) => x.li !== A.qb).li : tt.bk;
    A.qb = other; A.qf = 0.93; A.qAcc = -0.03; A.intX = 1.25;
    A.scrX = Math.min(1, 1.5 / Math.max(0.2, tt.tScr));
    const qi = tt.qbRushIdx, ds = Math.min(1, 1.3 / Math.max(0.05, tt.rush[qi].att));
    A.sR -= A.wR[qi] * (1 - ds); A.sRz -= A.wRz[qi] * (1 - ds); A.wR[qi] *= ds; A.wRz[qi] *= ds;
  };
  for (const A of tm) if (A.qbOut) swapQb(A);
  events.sort((a, b) => a.at - b.at);
  let ei = 0;

  const score = [0, 0], to = [3, 3];
  let q = 1, t = 900, poss = R.u() < 0.5 ? 0 : 1;
  const firstRecv = poss;
  let yl = 30, down = 1, dist = 10;
  const kickoff = (recv) => { poss = recv; yl = R.u() < 0.65 ? 30 : 18 + Math.floor(R.u() * 17); down = 1; dist = 10; t -= 4; };
  const turnover = (newYl) => { poss = 1 - poss; yl = clamp(Math.round(newYl), 1, 99); down = 1; dist = Math.min(10, 100 - yl); };
  kickoff(poss);
  // log.frames (optional) receives one record per line for the field view: where the play started
  // (cur: quarter, clock, offense, yard line, down, distance), what kind it was and the score after it.
  let cur = null;
  const POSN = { play: 1, kneel: 1, fg: 1, punt: 1, int: 1 };
  const L = log ? (s, kind = 'note', x) => { log.push(s); if (log.frames) log.frames.push({ q, t, ...(POSN[kind] ? cur : null), kind, text: s, s0: score[0], s1: score[1], ...x }); } : null;
  // defensive and return touchdowns: points on the scoreboard, no fantasy points here
  const defTd = (dt, what) => {
    score[dt] += 6; if (R.u() < 0.945) score[dt] += 1;
    tc[dt * NTC + TC.PTS] = score[dt];
    if (L) L(`   ${T[dt].abbr} ${what} for a TOUCHDOWN. ${T[0].abbr} ${score[0]}, ${T[1].abbr} ${score[1]}`, 'deftd', { o: dt });
  };
  const clk = () => `Q${q > 4 ? 'OT' : q} ${Math.max(0, Math.floor(t / 60))}:${String(Math.max(0, Math.floor(t % 60))).padStart(2, '0')}`;
  const spot = () => (yl === 50 ? '50' : yl < 50 ? `own ${yl}` : `opp ${100 - yl}`);
  const nm = (tmx, li) => tmx.t.P[li].name;
  let guard = 0, spikeBy = -1; // spikeBy: the offense that rushed to the line to spike on its next snap
  if (L) for (const A of tm) {
    const outs = A.t.P.filter((p, i) => A.exitAt[i] < 0).map((p) => p.name);
    if (outs.length) L(`— ${A.t.abbr} inactive: ${outs.join(', ')}${A.qbOut ? `. ${nm(A, A.qb)} starts at quarterback` : ''} —`);
  }

  for (;;) {
    if (++guard > 600) break;
    if (t <= 0) {
      if (q === 2) { q = 3; t = 900; to[0] = to[1] = 3; if (L) L(`— Halftime: ${T[0].abbr} ${score[0]}, ${T[1].abbr} ${score[1]} —`, 'break'); kickoff(1 - firstRecv); continue; }
      if (q === 4) { if (score[0] !== score[1]) break; q = 5; t = 600; to[0] = to[1] = 2; if (L) L('— Overtime —', 'break'); kickoff(R.u() < 0.5 ? 0 : 1); continue; }
      if (q >= 5) break;
      q++; t = 900; continue;
    }
    const o = poss, d = 1 - o, A = tm[o], tt = A.t, k = A.k;
    const lead = score[o] - score[d];
    const tGame = q <= 4 ? (4 - q) * 900 + t : t;
    const elapsed = q <= 4 ? 3600 - tGame : 3600;
    while (ei < events.length && events[ei].at <= elapsed) {
      const e = events[ei++], E = tm[e.ti];
      if (e.li === E.qb) { const was = nm(E, E.qb); swapQb(E); if (L) L(`   INJURY: ${was} leaves the game. ${nm(E, E.qb)} takes over at quarterback.`, 'inj'); } else if (L) L(`   INJURY: ${nm(E, e.li)} leaves the game.`, 'inj');
    }
    const toGoal = 100 - yl;
    const pre = L ? `${clk()} ${tt.abbr} ${down}&${dist >= toGoal ? 'G' : dist} at ${spot()}: ` : '';
    if (L) cur = { q, t, o, yl, down, dist, goal: dist >= toGoal };
    tc[o * NTC + TC.PLAYS]++;

    // ---- spike: out of timeouts with the clock running late in a half. It costs a down and stops the clock.
    if (spikeBy === o && down <= 3 && t > 1) {
      spikeBy = -1;
      st[(A.off + A.qb) * NS + PA]++; tc[o * NTC + TC.SPIKE]++;
      down++; t -= 1;
      if (L) L(`${pre}${nm(A, A.qb)} spikes the ball to stop the clock.`, 'kneel', { gain: 0 });
      continue;
    }
    spikeBy = -1;

    // ---- kneel-downs
    if (q === 4 && lead > 0 && down <= 3) {
      const kneels = 4 - down;
      const burn = Math.max(0, kneels - to[d]) * 40 + kneels * 2;
      if (t <= burn) {
        st[(A.off + A.qb) * NS + RA]++; st[(A.off + A.qb) * NS + RY] -= 1; tc[o * NTC + TC.KNEEL]++;
        yl = Math.max(1, yl - 1); down++; dist++;
        if (to[d] > 0) { to[d]--; t -= 2; } else t -= 42;
        if (L) L(`${pre}${nm(A, A.qb)} kneels to run out the clock.`, 'kneel', { gain: -1 });
        continue;
      }
    }
    if (q === 2 && t <= 18 && yl < 45 && down <= 3) {
      st[(A.off + A.qb) * NS + RA]++; st[(A.off + A.qb) * NS + RY] -= 1; tc[o * NTC + TC.KNEEL]++;
      if (L) L(`${pre}${nm(A, A.qb)} kneels to end the half.`, 'kneel', { gain: 0 });
      t = 0; continue;
    }

    // ---- fourth down, or seconds left in a half with the ball in range: kick now on any down
    const clockFg = down <= 3 && toGoal + 17 <= 57 && (t <= 5 || (t <= 9 && to[o] === 0)) && (q === 2 || (q >= 4 && lead <= 0 && lead >= -3));
    if (down === 4 || clockFg) {
      const fgDist = toGoal + 17;
      const late = q === 4 || q >= 5;
      const mustGo = late && lead < 0 && ((tGame < 300 && (lead < -3 || fgDist > 56)) || (lead <= -9 && tGame < 600));
      let go = mustGo && !clockFg;
      // Modern fourth-down behaviour (league rates 2023-2026, ESPN team totals: about 3.8 punts, 2.0
      // field-goal tries and 1.45 fourth-down tries per team per game). u2 decides field-goal range,
      // u decides whether to go; a team that goes for it more than most (goX > 1) clears the bar more often.
      const u = R.u() / tt.goX;
      const u2 = R.u(), fgRange = clockFg || fgDist <= 55 || (fgDist <= 59 && u2 < 0.45);
      if (!go && !clockFg) {
        if (fgRange) go = (dist <= 1 && u < 0.55) || (dist === 2 && u < 0.28);
        else if (yl >= 50) go = (dist <= 2 && u < 0.72) || (dist <= 5 && u < 0.4) || (dist <= 8 && u < 0.12);
        else if (yl >= 40) go = (dist <= 1 && u < 0.62) || (dist <= 2 && u < 0.3);
        else if (yl >= 25) go = dist <= 1 && u < 0.3;
      }
      if (!go) {
        if (fgRange || (late && lead >= -3 && lead <= 0 && tGame < 20 && fgDist <= 64)) {
          tc[o * NTC + TC.FGA]++;
          const p = clamp(1 / (1 + Math.exp((fgDist - 57) / 5)) - wFg * (fgDist / 40), 0.02, 0.99);
          t -= 5;
          if (R.u() < p) {
            score[o] += 3; tc[o * NTC + TC.PTS] += 3;
            if (L) L(`${pre}${fgDist}-yard field goal is GOOD. ${T[0].abbr} ${score[0]}, ${T[1].abbr} ${score[1]}`, 'fg', { good: true });
            if (q >= 5) break;
            kickoff(d);
          } else {
            if (L) L(`${pre}${fgDist}-yard field goal is no good.`, 'fg', { good: false });
            turnover(Math.max(20, 107 - yl));
          }
          continue;
        }
        tc[o * NTC + TC.PUNT]++;
        const net = clamp(42 + R.normal() * 9, 15, 68);
        const land = yl + net;
        if (L) L(`${pre}punt, ${Math.round(net)} yards.`, 'punt');
        t -= 8;
        if (R.u() < 0.007) { defTd(d, 'returns the punt'); if (q >= 5) break; kickoff(o); continue; }
        turnover(land >= 100 ? 20 : 100 - land);
        continue;
      }
      tc[o * NTC + TC.GO]++;
    }

    // ---- run or pass
    let lg = tt.baseLogit + k.passBias + A.plan + wPass;
    if (down === 1) lg += dist > 10 ? 0.3 : -0.2;
    else if (down === 2) lg += dist >= 8 ? 0.45 : dist <= 3 ? -0.55 : 0;
    else lg += dist >= 7 ? 2.0 : dist >= 3 ? 1.2 : -0.2;
    const frac = 1 - tGame / 3600;
    lg -= lead * PARAMS.scriptK * (0.3 + 1.7 * frac * frac);
    const lateQ4 = q === 4 && tGame < 420;
    if (lateQ4) lg += PARAMS.lateK * (lead < -8 ? 2.5 : lead < 0 ? 1.5 : lead > 0 ? -1.2 : 0);
    const twoMin = q === 2 && t <= 120 && yl > 20;
    if (twoMin) lg += 1.0;
    if (toGoal <= 10) lg += k.glBias - 0.3;
    const hurry = (lateQ4 && lead < 0) || twoMin || (q === 4 && tGame < 120 && lead <= 0);
    const milk = q === 4 && tGame < 360 && lead > 0;

    const inRz = toGoal <= 20;
    const clutch = down >= 3 ? k.sustain : 1;
    let gain = 0, inbounds = true, stopped = false, td = false, lost = false, desc = '';
    const qbi = (A.off + A.qb) * NS;

    if (R.u() < sigmoid(lg)) {
      // dropback
      tc[o * NTC + TC.DROP]++;
      const u = R.u();
      const pSack = tt.pSack * k.sackM * (down >= 3 && dist >= 7 ? 1.3 : 1);
      if (u < pSack) {
        tc[o * NTC + TC.SACK]++;
        gain = -(3 + Math.floor(R.u() * 8));
        if (R.u() < 0.02 * wFum) { lost = true; st[qbi + FUML]++; }
        if (L) desc = `${nm(A, A.qb)} sacked for ${-gain}${lost ? ', FUMBLE lost' : ''}.`;
      } else if (u < pSack + tt.pScr * A.qf * A.scrX) {
        tc[o * NTC + TC.SCR]++;
        const m = Math.max(0.5, tt.qbYpc * 1.25 * k.qbYm * A.qf * A.rushEff * env * (inRz ? k.rzEff : 1) * clutch);
        gain = Math.round(-2 + (m + 2) * Math.exp(S_RUSH * R.normal() - S_RUSH * S_RUSH / 2));
        if (gain >= toGoal) { gain = toGoal; td = true; st[qbi + RTD]++; tc[o * NTC + TC.TDR]++; }
        st[qbi + RA]++; st[qbi + RY] += gain;
        if (R.u() < 0.2) inbounds = false;
        if (L) desc = `${nm(A, A.qb)} scrambles for ${gain}${td ? ', TOUCHDOWN' : ''}.`;
      } else {
        st[qbi + PA]++;
        if (R.u() < tt.pUnt) { stopped = true; if (L) desc = `${nm(A, A.qb)} throws it away.`; } else {
          // choose the target
          const w = toGoal <= 12 ? A.wTz : A.wT, sw = toGoal <= 12 ? A.sTz : A.sT, nr = tt.rec.length;
          let ri = pick(w, nr, sw, R.u());
          for (let tries = 0; tries < 6 && A.exitAt[tt.rec[ri].i] <= elapsed; tries++) ri = pick(w, nr, sw, R.u());
          const r = tt.rec[ri], pi = (A.off + r.i) * NS;
          st[pi + TGT]++;
          const desperate = lateQ4 && lead < -8;
          if (R.u() < tt.pInt * k.intM * wInt * A.intX * (desperate ? 1.4 : 1)) {
            st[qbi + INT]++;
            if (L) L(`${pre}${nm(A, A.qb)} pass intended for ${nm(A, r.i)} is INTERCEPTED.`, 'int');
            t -= 7;
            if (R.u() < 0.09) { defTd(d, 'returns the interception'); if (q >= 5) break; kickoff(o); continue; }
            const land = yl + 8;
            turnover(land >= 100 ? 20 : 100 - land);
            continue;
          }
          const pc = clamp(r.cr * k.cm[ri] + A.acc + A.qAcc + wCmp, 0.05, 0.97);
          if (R.u() < pc) {
            const s = recS(tt.P[r.i].pos) * A.vd[r.i];
            const m = Math.max(1, r.ypr * k.ymT[ri] * A.form[r.i] * A.qf * A.passEff * env * wYd * (inRz ? k.rzEff : 1) * clutch);
            gain = Math.round(-1 + (m + 1) * Math.exp(s * R.normal() - s * s / 2));
            if (gain >= toGoal) { gain = toGoal; td = true; st[pi + RECTD]++; st[qbi + PTD]++; tc[o * NTC + TC.TDP]++; }
            st[pi + REC]++; st[pi + RECY] += gain; st[qbi + PC]++; st[qbi + PY] += gain;
            if (!td && R.u() < 0.006 * wFum) { lost = true; st[pi + FUML]++; }
            if (R.u() < (hurry ? 0.4 : 0.17)) inbounds = false;
            if (L) desc = `${nm(A, A.qb)} to ${nm(A, r.i)} for ${gain}${td ? ', TOUCHDOWN' : ''}${lost ? ', FUMBLE lost' : ''}.`;
          } else { stopped = true; if (L) desc = `${nm(A, A.qb)} incomplete to ${nm(A, r.i)}.`; }
        }
      }
    } else {
      tc[o * NTC + TC.RUN]++;
      const w = toGoal <= 5 ? A.wRz : A.wR, sw = toGoal <= 5 ? A.sRz : A.sR, nu = tt.rush.length;
      let ri = pick(w, nu, sw, R.u());
      for (let tries = 0; tries < 6 && ri !== tt.qbRushIdx && A.exitAt[tt.rush[ri].i] <= elapsed; tries++) ri = pick(w, nu, sw, R.u());
      const r = tt.rush[ri], rli = ri === tt.qbRushIdx ? A.qb : r.i, pi = (A.off + rli) * NS;
      const m = Math.max(0.5, r.ypc * k.ymR[ri] * A.form[rli] * A.rushEff * env * (inRz ? k.rzEff : 1) * clutch);
      const sr = S_RUSH * A.vd[rli];
      gain = Math.round(-3 + (m + 3) * Math.exp(sr * R.normal() - sr * sr / 2));
      if (gain >= toGoal) { gain = toGoal; td = true; st[pi + RTD]++; tc[o * NTC + TC.TDR]++; }
      st[pi + RA]++; st[pi + RY] += gain;
      if (!td && R.u() < 0.007 * wFum) { lost = true; st[pi + FUML]++; }
      if (R.u() < (hurry ? 0.25 : 0.08)) inbounds = false;
      if (L) desc = `${nm(A, rli)} runs for ${gain}${td ? ', TOUCHDOWN' : ''}${lost ? ', FUMBLE lost' : ''}.`;
    }

    // ---- clock
    let dt = 6;
    if (!stopped && inbounds && !td) {
      // left: seconds on the clock once the play is over. alive: the offense keeps the ball.
      const left = t - dt, alive = !lost && !(down === 4 && gain < dist), spot = yl + gain;
      if (milk && to[d] > 0 && tGame < 150) to[d]--;                                   // the defense stops the clock
      else if (hurry && alive && left > 0 && left <= 75 && to[o] > 0) { to[o]--; tc[o * NTC + TC.TMO]++; dt += 1; } // the offense does
      // no timeouts left: hurry to the line and spike it, when there is time to and a score is in reach
      else if (hurry && alive && left >= 12 && left <= SPIKE_T && (q === 2 ? spot >= 50 : lead >= -8)) { spikeBy = o; dt += 11; }
      else dt += hurry ? 13 : milk ? 37 : 31 * G.tempo;
    }
    t -= dt; tc[o * NTC + TC.TOP] += dt;

    // ---- result
    if (td) {
      score[o] += 6;
      const two = q === 4 && (lead + 6 === -2 || lead + 6 === -5 || lead + 6 === 1) && tGame < 600;
      if (two) { if (R.u() < 0.47) score[o] += 2; } else if (R.u() < 0.945) score[o] += 1;
      tc[o * NTC + TC.PTS] = score[o];
      if (L) L(`${pre}${desc} ${T[0].abbr} ${score[0]}, ${T[1].abbr} ${score[1]}`, 'play', { gain, td: true });
      if (q >= 5) break;
      kickoff(d);
      continue;
    }
    if (L) L(pre + desc, 'play', { gain, lost, inc: stopped });
    yl += gain;
    if (yl < 1) yl = 1;
    if (lost) {
      if (R.u() < 0.06) { defTd(d, 'returns the fumble'); if (q >= 5) break; kickoff(o); continue; }
      turnover(100 - yl); continue;
    }
    if (gain >= dist) { down = 1; dist = Math.min(10, 100 - yl); } else {
      down++; dist -= gain;
      if (down > 4) { if (L) L(`   Turnover on downs.`, 'downs'); turnover(100 - yl); }
    }
  }
  tc[TC.PTS] = score[0]; tc[NTC + TC.PTS] = score[1];
  if (L) L(`FINAL: ${T[0].abbr} ${score[0]}, ${T[1].abbr} ${score[1]}`, 'final');
}

/* ---------------------------------------------------------- calibration */
/** Run n games and return mean stats per player and mean team counters. */
export function pilot(G, n, seed, wxPrior = null) {
  const R = makeRng(seed);
  const st = new Float32Array(G.np * NS), tc = new Float64Array(2 * NTC);
  const sumSt = new Float64Array(G.np * NS), sumTc = new Float64Array(2 * NTC);
  for (let i = 0; i < n; i++) {
    st.fill(0); tc.fill(0);
    simGame(G, R, wxPrior ? sampleWeather(wxPrior, R) : null, st, tc, null);
    for (let j = 0; j < st.length; j++) sumSt[j] += st[j];
    for (let j = 0; j < tc.length; j++) sumTc[j] += tc[j];
  }
  for (let j = 0; j < sumSt.length; j++) sumSt[j] /= n;
  for (let j = 0; j < sumTc.length; j++) sumTc[j] /= n;
  return { st: sumSt, tc: sumTc };
}

/** Run n games and return each player's average fantasy points and how much they swing (sd / mean). */
export function pilotPts(G, n, seed, wxPrior = null) {
  const R = makeRng(seed), coef = G.coef;
  const st = new Float32Array(G.np * NS), tc = new Float64Array(2 * NTC);
  const s1 = new Float64Array(G.np), s2 = new Float64Array(G.np), pts = [0, 0];
  for (let i = 0; i < n; i++) {
    st.fill(0); tc.fill(0);
    simGame(G, R, wxPrior ? sampleWeather(wxPrior, R) : null, st, tc, null);
    for (let p = 0; p < G.np; p++) { let f = 0; const b = p * NS; for (let j = 0; j < NS; j++) f += st[b + j] * coef[j]; s1[p] += f; s2[p] += f * f; }
    pts[0] += tc[TC.PTS]; pts[1] += tc[NTC + TC.PTS];
  }
  const mean = new Float64Array(G.np), cv = new Float64Array(G.np);
  for (let p = 0; p < G.np; p++) { mean[p] = s1[p] / n; const v = Math.max(0, s2[p] / n - mean[p] * mean[p]); cv[p] = mean[p] > 0.5 ? Math.sqrt(v) / mean[p] : 0; }
  return { mean, cv, pts: [pts[0] / n, pts[1] / n] };
}

/**
 * Tune one game in three stages.
 * 1. Averages: play volume, run/pass split, each player's share, efficiency and
 *    touchdowns are fitted to the Sleeper projections. Pass the stadium's normal
 *    weather as `wx`, so only an unusual forecast moves the averages afterwards.
 * 2. Spread: each player with a target (row.cvT, the spread real players in his
 *    position and scoring range show) is widened or narrowed until his simulated
 *    spread matches it, with the average held where it was. row.vol (a multiple of
 *    the engine's own spread) is the older, relative way to ask for the same thing.
 * 3. Scoring level: with G.vegas = outside points for [home, away] (js/gamepriors.js: the teams'
 *    own scoring history mixed with the betting line) and a weight (G.vegasW, else the vegasW
 *    option), each team's touchdowns move that share of the way from what the projections imply
 *    toward the outside number.
 */
export function calibrateGame(G, { iters = 6, n = 350, seed = 7, wx = null, vegasW = 0 } = {}) {
  const pw = (ratio, e, lo = 0.5, hi = 2) => clamp(Math.pow(clamp(ratio, 0.05, 20), e), lo, hi);
  let pass = 0;
  const step = (damp = 0.8) => {
    const { st, tc } = pilot(G, n, seed + (pass++) * 101, wx);
    let simPlays = 0, tgtPlays = 0;
    const perTeam = [0, 1].map((ti) => {
      const t = G.teams[ti], b = ti * NTC;
      const plays = tc[b + TC.DROP] + tc[b + TC.RUN] + tc[b + TC.KNEEL];
      simPlays += plays; tgtPlays += t.tPlays;
      return plays;
    });
    G.tempo = clamp(G.tempo * pw(simPlays / tgtPlays, 1.0 * damp, 0.8, 1.25), 0.45, 2.2);
    for (let ti = 0; ti < 2; ti++) {
      const t = G.teams[ti], k = t.k, off = G.off[ti], b = ti * NTC;
      const S = (li, key) => st[(off + li) * NS + key];
      const SQ = (key) => t.qbs.reduce((a, q) => a + S(q.li, key), 0);
      // drive length: this team's share of the game's plays
      k.sustain = clamp(k.sustain * pw((t.tPlays / tgtPlays) / (perTeam[ti] / simPlays), 1.6 * damp, 0.8, 1.25), 0.45, 2.2);
      // run / pass split
      const sPA = SQ(PA), sRA = tc[b + TC.RUN] + tc[b + TC.SCR] + tc[b + TC.KNEEL];
      k.passBias = clamp(k.passBias + damp * 0.9 * (logit(t.tPA / (t.tPA + t.tRA)) - logit(clamp(sPA / (sPA + sRA), 0.05, 0.95))), -2.5, 2.5);
      k.sackM = clamp(k.sackM * pw((t.tSack / (t.tPA + t.tSack)) / Math.max(1e-4, tc[b + TC.SACK] / (sPA + tc[b + TC.SACK])), 0.8 * damp), 0.3, 3);
      k.intM = clamp(k.intM * pw((t.tInt / t.tPA) / Math.max(1e-4, SQ(INT) / Math.max(1, sPA)), 0.7 * damp), 0.3, 3);
      // receivers
      const sumTgtT = t.rec.reduce((a, r) => a + r.tgt, 0), sumTgtS = t.rec.reduce((a, r) => a + S(r.i, TGT), 0);
      const sumTdT = t.tRecTD, sumTdS = t.rec.reduce((a, r) => a + S(r.i, RECTD), 0);
      t.rec.forEach((r, i) => {
        const sT = S(r.i, TGT), sR = S(r.i, REC), sY = S(r.i, RECY), sD = S(r.i, RECTD);
        if (sT > 0.02) k.wT[i] *= pw((r.tgt / sumTgtT) / (sT / sumTgtS), 0.9 * damp);
        if (sT > 0.3) k.cm[i] = clamp(k.cm[i] * pw(r.cr / (sR / sT), 0.9 * damp, 0.8, 1.25), 0.5, 1.6);
        if (sR > 0.3) k.ymT[i] = clamp(k.ymT[i] * pw(r.ypr / (sY / sR), 0.9 * damp, 0.8, 1.25), 0.4, 2.5);
        if (sumTdT > 0.05 && sumTdS > 0.02 && r.td > 0.005) k.rzT[i] = clamp(k.rzT[i] * pw((r.td / sumTdT) / Math.max(0.002, sD / sumTdS), 0.6 * damp), 0.05, 12);
      });
      // rushers (the QB's designed runs are the last entry)
      const sumAttT = t.rush.reduce((a, r) => a + r.att, 0), sumAttS = t.rush.reduce((a, r, i) => a + (i === t.qbRushIdx ? Math.max(0.01, SQ(RA) - tc[b + TC.SCR] - tc[b + TC.KNEEL]) : S(r.i, RA)), 0);
      const sumRtdT = t.tRushTD, sumRtdS = t.rush.reduce((a, r, i) => a + (i === t.qbRushIdx ? SQ(RTD) : S(r.i, RTD)), 0);
      t.rush.forEach((r, i) => {
        const isQb = i === t.qbRushIdx;
        const sA = isQb ? Math.max(0.01, SQ(RA) - tc[b + TC.SCR] - tc[b + TC.KNEEL]) : S(r.i, RA), sY = isQb ? SQ(RY) : S(r.i, RY), sD = isQb ? SQ(RTD) : S(r.i, RTD);
        if (isQb) {
          // match the QB's total rushing line (scrambles + designed runs + kneels)
          const want = Math.max(0.05, t.tQbRush - tc[b + TC.SCR] - tc[b + TC.KNEEL]);
          k.wR[i] = clamp(k.wR[i] * pw(want / sA, 0.8 * damp), 0.01, 20);
          const tgtY = t.tQbRushYd || 0, sAll = SQ(RA);
          if (sAll > 0.3 && tgtY > 0) { const f = pw((tgtY + tc[b + TC.KNEEL]) / Math.max(0.5, sY + tc[b + TC.KNEEL]), 0.8 * damp, 0.8, 1.25); k.ymR[i] = clamp(k.ymR[i] * f, 0.3, 3); k.qbYm = clamp(k.qbYm * f, 0.3, 3); }
        } else {
          if (sA > 0.02) k.wR[i] *= pw((r.att / sumAttT) / (sA / sumAttS), 0.9 * damp);
          if (sA > 0.3) k.ymR[i] = clamp(k.ymR[i] * pw(r.ypc / (sY / sA), 0.9 * damp, 0.8, 1.25), 0.4, 2.5);
        }
        if (sumRtdT > 0.05 && sumRtdS > 0.02 && r.td > 0.005) k.rzR[i] = clamp(k.rzR[i] * pw((r.td / sumRtdT) / Math.max(0.002, sD / sumRtdS), 0.6 * damp), 0.05, 12);
      });
      // touchdowns: team total, then the pass/rush split near the goal line
      const tdT = sumTdT + sumRtdT, tdS = sumTdS + sumRtdS;
      if (tdT > 0.2 && tdS > 0.05) {
        k.rzEff = clamp(k.rzEff * pw(tdT / tdS, 0.9 * damp, 0.75, 1.35), 0.3, 4);
        const pT = clamp(sumTdT / tdT, 0.05, 0.95), pS = clamp(sumTdS / tdS, 0.05, 0.95);
        k.glBias = clamp(k.glBias + damp * 0.9 * (logit(pT) - logit(pS)), -3, 3);
      }
    }
  };
  for (let it = 0; it < iters; it++) step(it < 2 ? 1 : 0.8);

  // ---- stage 2: player-specific swing
  let volPlayers = [];
  G.teams.forEach((t, ti) => t.P.forEach((p, li) => { if (p.cvT > 0 || (p.vol && Math.abs(p.vol - 1) > 0.04)) volPlayers.push({ t, li, gi: G.off[ti] + li, vol: p.vol, cvT: p.cvT }); }));
  G.cvFit = null;
  if (volPlayers.length) {
    G.injMode = 1; // spreads are compared with real games a player finished healthy
    const base = pilotPts(G, 600, seed + 5001, wx);
    for (const v of volPlayers) {
      v.cv0 = base.cv[v.gi];
      if (v.cvT > 0 && v.cv0) v.vol = clamp(v.cvT / v.cv0, 0.6, 1.8);
      v.target = v.cv0 * v.vol;
      if (base.mean[v.gi] < 2 || !v.cv0 || Math.abs(v.vol - 1) <= 0.04) { v.skip = true; continue; }
      if (v.vol > 1) v.t.vs[v.li] = Math.sqrt(Math.max(0, v.target ** 2 - v.cv0 ** 2)) * 0.8;
      else v.t.vd[v.li] = clamp(Math.pow(v.vol, 2), 0.2, 1);
    }
    G.injMode = 0; step(0.9); step(0.8); G.injMode = 1;
    const again = pilotPts(G, 600, seed + 5002, wx);
    for (const v of volPlayers) {
      if (v.skip) continue;
      const cv1 = again.cv[v.gi];
      if (v.vol > 1) {
        const got = cv1 ** 2 - v.cv0 ** 2, want = v.target ** 2 - v.cv0 ** 2;
        v.t.vs[v.li] = clamp(v.t.vs[v.li] * Math.sqrt(clamp(want / Math.max(got, 1e-4), 0.3, 3)), 0, 1.1);
      } else v.t.vd[v.li] = clamp(v.t.vd[v.li] * Math.pow(clamp(v.target / Math.max(cv1, 0.01), 0.6, 1.4), 2), 0.1, 1);
    }
    G.injMode = 0;
    step(1); step(0.9); step(0.8);
    G.cvFit = volPlayers.filter((v) => v.cvT > 0).map((v) => [v.gi, v.cv0, v.cvT]);
  }

  // ---- stage 3: scoring level against the betting line
  const vw = G.vegasW ?? vegasW;
  if (G.vegas && vw > 0) {
    let now = pilotPts(G, 400, seed + 6001, wx).pts;
    const natural = now.slice();
    const target = [0, 1].map((ti) => (G.vegas[ti] > 0 ? natural[ti] * Math.pow(G.vegas[ti] / Math.max(natural[ti], 3), vw) : natural[ti]));
    for (let round = 0; round < 2; round++) {
      G.teams.forEach((t, ti) => {
        const g = clamp(Math.pow(target[ti] / Math.max(now[ti], 3), round ? 1.15 : 1.3), 0.75, 1.35);
        const y = Math.pow(g, 0.25);
        for (const r of t.rec) { r.td *= g; r.ypr *= y; }
        for (const r of t.rush) { r.td *= g; r.ypc *= y; }
        t.tRecTD *= g; t.tRushTD *= g; t.qbYpc *= y; t.tQbRushYd *= y; t.tdScale *= g;
      });
      step(0.9); step(0.8);
      now = pilotPts(G, 400, seed + 6002 + round, wx).pts;
    }
    G.vegasFit = { natural, target, final: now, line: G.vegas.slice() };
  }
  G.calibrated = true;
  return G;
}

/** Export / import everything calibration changed, so a tuned game can be cached or rebuilt elsewhere. */
export const exportKnobs = (G) => JSON.parse(JSON.stringify({
  tempo: G.tempo, vegasFit: G.vegasFit,
  teams: G.teams.map((t) => ({ k: t.k, vs: Array.from(t.vs), vd: Array.from(t.vd), tdScale: t.tdScale, rec: t.rec.map((r) => [r.td, r.ypr]), rush: t.rush.map((r) => [r.td, r.ypc]),
    tRecTD: t.tRecTD, tRushTD: t.tRushTD, qbYpc: t.qbYpc, tQbRushYd: t.tQbRushYd })),
}));
export function importKnobs(G, saved) {
  G.tempo = saved.tempo; G.vegasFit = saved.vegasFit || null;
  G.teams.forEach((t, i) => {
    const s = saved.teams[i];
    t.k = JSON.parse(JSON.stringify(s.k)); t.vs = Float64Array.from(s.vs); t.vd = Float64Array.from(s.vd); t.tdScale = s.tdScale;
    t.rec.forEach((r, j) => { if (s.rec[j]) [r.td, r.ypr] = s.rec[j]; });
    t.rush.forEach((r, j) => { if (s.rush[j]) [r.td, r.ypc] = s.rush[j]; });
    t.tRecTD = s.tRecTD; t.tRushTD = s.tRushTD; t.qbYpc = s.qbYpc; t.tQbRushYd = s.tQbRushYd;
  });
  G.calibrated = true;
}
