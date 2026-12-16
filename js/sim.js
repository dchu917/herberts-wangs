import { rng, normCdf } from './util.js';
import { CONFIG } from './config.js';
import { weekGames } from './analytics.js';

// Fixed (non-reseeding) Sleeper-style bracket templates, by seed.
function template(n) {
  const S = (k) => ({ seed: k });
  if (n <= 4) return [
    { m: 1, r: 1, t1: S(1), t2: S(4) }, { m: 2, r: 1, t1: S(2), t2: S(3) },
    { m: 3, r: 2, t1: { w: 1 }, t2: { w: 2 }, p: 1 }, { m: 4, r: 2, t1: { l: 1 }, t2: { l: 2 }, p: 3 },
  ];
  if (n <= 6) return [
    { m: 1, r: 1, t1: S(4), t2: S(5) }, { m: 2, r: 1, t1: S(3), t2: S(6) },
    { m: 3, r: 2, t1: S(1), t2: { w: 1 } }, { m: 4, r: 2, t1: S(2), t2: { w: 2 } },
    { m: 5, r: 3, t1: { w: 3 }, t2: { w: 4 }, p: 1 }, { m: 6, r: 3, t1: { l: 3 }, t2: { l: 4 }, p: 3 },
  ];
  return [
    { m: 1, r: 1, t1: S(1), t2: S(8) }, { m: 2, r: 1, t1: S(4), t2: S(5) }, { m: 3, r: 1, t1: S(3), t2: S(6) }, { m: 4, r: 1, t1: S(2), t2: S(7) },
    { m: 5, r: 2, t1: { w: 1 }, t2: { w: 2 } }, { m: 6, r: 2, t1: { w: 3 }, t2: { w: 4 } },
    { m: 7, r: 3, t1: { w: 5 }, t2: { w: 6 }, p: 1 }, { m: 8, r: 3, t1: { l: 5 }, t2: { l: 6 }, p: 3 },
  ];
}

// Convert Sleeper's winners_bracket into the same shape (teams given as roster ids).
// replay: a slot that was filled by an earlier match goes back to "winner of match n"
function fromSleeper(br, replay = false) {
  // Sleeper does not always keep "winner of match n" once a slot is filled, so in a replay it is
  // rebuilt: a team that played in an earlier round got here by winning (or losing) that match.
  const side = (x, rid, from) => {
    if (!replay) return rid ? { rid } : from;
    if (from) return from;
    const prev = br.filter((y) => y.r < x.r && (y.t1 === rid || y.t2 === rid)).sort((a, b) => b.r - a.r)[0];
    return prev ? (prev.w === rid ? { w: prev.m } : { l: prev.m }) : rid ? { rid } : from;
  };
  return br.map((x) => ({
    m: x.m, r: x.r, p: x.p,
    t1: side(x, x.t1, x.t1_from), t2: side(x, x.t2, x.t2_from),
    w: x.w ?? null, l: x.l ?? null,
  }));
}

/**
 * Monte Carlo over the rest of the regular season and the championship bracket.
 * dists[w][rid] = { mean, sd, score? } for every week still to be played. When a
 * week carries `score` (that team's fantasy score in each play-by-play
 * simulation of the week's NFL games), each simulated season picks one of those
 * simulated weeks at random and every team takes its score from that same week,
 * so teams that share or oppose NFL players rise and fall together. Weeks
 * without it fall back to an independent normal draw.
 *
 * Every simulated season is a "world". With mode 'worlds' (the default) each one is recorded:
 * which simulated version of each week it used, every team's wins and seed, who met whom in
 * the bracket and who won. mode 'uncorrelated' gives every team its own random version of
 * each week (teams no longer rise and fall together); mode 'naive' draws plain bell curves.
 */
export function simulate(S, A, dists, { trials = 20000, seed = 20261208, mode = 'worlds', from = null } = {}) {
  // from: replay the season as if only weeks 1..from had been played (used to rerun a finished
  // season's playoffs from the start). Real results after that week are ignored.
  const done = from ?? S.completed, replay = from != null && from < S.completed;
  const R = rng(seed);
  const teams = S.teams.map((t) => t.rid);
  const N = teams.length;
  const idx = new Map(teams.map((r, i) => [r, i]));
  const baseW = teams.map((r) => { const t = S.teamById.get(r); return t.wins + t.ties / 2; });
  // in a replay, points for are counted from the weeks played up to that point
  const basePF = teams.map((r) => (replay ? S.weeks.filter((w) => w <= Math.min(done, S.regEnd)).reduce((s, w) => s + ((S.matchups[w] || []).find((x) => x.roster_id === r)?.points || 0), 0) : S.teamById.get(r).fpts));
  const regWeeks = [];
  for (let w = done + 1; w <= S.regEnd; w++) regWeeks.push(w);
  const pairs = Object.fromEntries(regWeeks.map((w) => [w, weekGames(S, w).map((g) => [idx.get(g.a.roster_id), idx.get(g.b.roster_id)])]));
  const P = Math.min(S.nPlayoff, N);
  const seasonDone = regWeeks.length === 0;
  const useSleeperBracket = seasonDone && S.winners?.length && S.winners.some((m) => m.t1 || m.t2);
  const bracket = useSleeperBracket ? fromSleeper(S.winners, replay) : template(P);
  const roundWeeks = (r) => {
    const t = S.settings.playoff_round_type;
    if (t === 2) return [S.pws + (r - 1) * 2, S.pws + (r - 1) * 2 + 1];
    const w = S.pws + r - 1;
    const maxR = Math.max(...bracket.map((m) => m.r));
    return t === 1 && r === maxR ? [w, w + 1] : [w];
  };
  const draw = (w, rid) => {
    // Already-scored weeks (e.g. a finished playoff round) use the actual score.
    if (w <= done) { const row = (S.matchups[w] || []).find((x) => x.roster_id === rid); return row?.points || 0; }
    const d = dists[w]?.[rid];
    if (!d) return 0;
    if (mode !== 'naive' && d.score?.length) return d.score[mode === 'uncorrelated' ? Math.floor(R.u() * d.score.length) : pickIdx[w] % d.score.length];
    return Math.max(0, d.mean + d.sd * R.normal());
  };

  // ---- opponent picks (CONFIG.opponentPicks): a picker takes the opponent it is most likely to beat
  // in that round, judged over every simulation of the round's week(s), not the one being played out.
  const picks = !!CONFIG.opponentPicks && P === 6;
  const winP = {};
  const winProb = (r, a, b) => {
    const M = (winP[r] ||= new Float32Array(N * N).fill(-1));
    if (M[a * N + b] >= 0) return M[a * N + b];
    const wks = roundWeeks(r), da = wks.map((w) => dists[w]?.[teams[a]]), db = wks.map((w) => dists[w]?.[teams[b]]);
    const L = Math.min(...[...da, ...db].map((d) => d?.score?.length || 0));
    let p = 0.5;
    if (L > 0) {
      let s = 0;
      for (let k = 0; k < L; k++) { let x = 0, y = 0; for (let j = 0; j < wks.length; j++) { x += da[j].score[k]; y += db[j].score[k]; } s += x > y ? 1 : x === y ? 0.5 : 0; }
      p = s / L;
    } else if (da.every((d) => d?.mean != null) && db.every((d) => d?.mean != null)) {
      const m = da.reduce((s, d) => s + d.mean, 0) - db.reduce((s, d) => s + d.mean, 0), v = [...da, ...db].reduce((s, d) => s + (d.sd || 0) ** 2, 0);
      p = v > 0 ? normCdf(m / Math.sqrt(v)) : m > 0 ? 1 : m < 0 ? 0 : 0.5;
    }
    M[a * N + b] = p; M[b * N + a] = 1 - p;
    return p;
  };
  // options are listed worst seed first, so an even chance goes to the worse seed
  const choose = (r, picker, opts) => opts.reduce((best, x) => (winProb(r, picker, x) > winProb(r, picker, best) + 1e-9 ? x : best));
  // a round already played (and not being replayed) keeps the pairings and results Sleeper recorded
  const realRound = (r) => {
    if (!roundWeeks(r).every((wk) => wk <= done) || !S.winners?.length) return null;
    const ms = S.winners.filter((m) => m.r === r && (!m.p || m.p === 1) && m.w != null && m.t1 != null && m.t2 != null);
    return ms.length ? ms : null;
  };

  const seedCt = teams.map(() => new Float64Array(N));
  const pickCt = teams.map(() => new Float64Array(N));
  const po = new Float64Array(N), bye = new Float64Array(N), fin = new Float64Array(N), champ = new Float64Array(N), winsSum = new Float64Array(N);
  const firstW = regWeeks[0];
  const stake = teams.map(() => ({}));
  const byes = P === 6 ? 2 : 0;
  const order = new Array(N);

  const simWeeks = Object.keys(dists).map(Number).filter((w) => w > done);
  const pickIdx = {};
  const simmed = simWeeks.filter((w) => Object.values(dists[w] || {}).some((d) => d?.score?.length));
  const lenW = Object.fromEntries(simWeeks.map((w) => [w, Object.values(dists[w] || {}).find((d) => d?.score?.length)?.score.length || 0]));
  // A world is one run of the weekly simulations from start to finish: world t is simulation t of
  // every remaining week, and simulation t of a week starts from what happened in simulation t of the
  // week before (see play() in simcore.js). So there are exactly as many worlds as simulations.
  const chainLen = Math.max(0, ...Object.values(lenW)), chained = mode === 'worlds' && chainLen > 0;
  if (chained) trials = chainLen;
  const rounds = [...new Set(bracket.filter((m) => !m.p || m.p === 1).map((m) => m.r))].sort((a, b) => a - b).map((r) => ({ r, weeks: roundWeeks(r) }));
  const worlds = { n: trials, N, weeks: simWeeks, pick: Object.fromEntries(simWeeks.map((w) => [w, new Uint16Array(trials)])),
    seed: new Uint8Array(trials * N), wins2: new Uint8Array(trials * N), elim: new Uint8Array(trials * N),
    opp: Object.fromEntries(rounds.map(({ r }) => [r, new Int8Array(trials * N).fill(-1)])) };
  for (let t = 0; t < trials; t++) {
    for (const w of simWeeks) { pickIdx[w] = chained ? t : Math.floor(R.u() * 1e9); if (lenW[w]) worlds.pick[w][t] = pickIdx[w] % lenW[w]; }
    const W = baseW.slice(), PF = basePF.slice();
    const key = new Array(N).fill('');
    for (const w of regWeeks) {
      const sc = teams.map((rid) => draw(w, rid));
      for (let i = 0; i < N; i++) PF[i] += sc[i];
      for (const [a, b] of pairs[w]) {
        if (a == null || b == null) continue;
        if (sc[a] > sc[b]) W[a] += 1; else if (sc[b] > sc[a]) W[b] += 1; else { W[a] += 0.5; W[b] += 0.5; }
        if (w === firstW) { key[a] += sc[a] > sc[b] ? 'W' : 'L'; key[b] += sc[b] > sc[a] ? 'W' : 'L'; }
      }
      if (S.medianGame) {
        const sorted = [...sc].sort((x, y) => y - x);
        const half = N / 2;
        const cut = (sorted[half - 1] + sorted[half]) / 2;
        for (let i = 0; i < N; i++) {
          if (sc[i] > cut) W[i] += 1; else if (sc[i] === cut) W[i] += 0.5;
          if (w === firstW) key[i] += sc[i] > cut ? 'W' : 'L';
        }
      }
    }
    for (let i = 0; i < N; i++) { order[i] = i; winsSum[i] += W[i]; }
    order.sort((a, b) => W[b] - W[a] || PF[b] - PF[a]);
    const seedOf = new Array(N);
    order.forEach((ti, k) => { seedOf[ti] = k + 1; seedCt[ti][k]++; worlds.seed[t * N + ti] = k + 1; worlds.wins2[t * N + ti] = Math.round(W[ti] * 2); });
    for (let k = 0; k < P; k++) po[order[k]]++;
    for (let k = 0; k < byes; k++) bye[order[k]]++;
    if (firstW) for (let i = 0; i < N; i++) {
      const s = (stake[i][key[i]] ||= { n: 0, po: 0, bye: 0 });
      s.n++; if (seedOf[i] <= P) s.po++; if (seedOf[i] <= byes) s.bye++;
    }

    // ---- playoffs ----
    const res = {};
    const sideTeam = (side) => {
      if (!side) return null;
      if (side.seed) return order[side.seed - 1];
      if (side.rid != null) return idx.get(side.rid);
      if (side.w != null) return res[side.w]?.w ?? null;
      if (side.l != null) return res[side.l]?.l ?? null;
      return null;
    };
    const elim = new Array(N).fill(0);
    let champion = null, runnerUp = null;
    if (picks) {
      const play = (r, a, b) => {
        let sa = 0, sb = 0;
        for (const wk of roundWeeks(r)) { sa += draw(wk, teams[a]); sb += draw(wk, teams[b]); }
        const w = sa === sb ? (seedOf[a] < seedOf[b] ? a : b) : sa > sb ? a : b;
        return { a, b, w, l: w === a ? b : a };
      };
      const round = (r, made) => {
        const real = realRound(r);
        const ms = real ? real.map((m) => ({ a: idx.get(m.t1), b: idx.get(m.t2), w: idx.get(m.w), l: idx.get(m.l) })) : made().map(([a, b]) => play(r, a, b));
        for (const m of ms) { if (!elim[m.l]) elim[m.l] = r; worlds.opp[r][t * N + m.a] = m.b; worlds.opp[r][t * N + m.b] = m.a; }
        return ms;
      };
      const sd = (k) => order[k - 1];
      const qf = round(1, () => { const p = choose(1, sd(3), [sd(6), sd(5)]); return [[sd(3), p], [sd(4), p === sd(6) ? sd(5) : sd(6)]]; });
      const qw = qf.map((m) => m.w).sort((x, y) => seedOf[y] - seedOf[x]);
      const sf = round(2, () => { const p = choose(2, sd(1), qw); return [[sd(1), p], [sd(2), qw.find((x) => x !== p)]]; });
      const [f] = round(3, () => [[sf[0].w, sf[1].w]]);
      champion = f.w; runnerUp = f.l;
    } else for (const m of [...bracket].sort((a, b) => a.r - b.r || a.m - b.m)) {
      const a = sideTeam(m.t1), b = sideTeam(m.t2);
      if (a == null || b == null) continue;
      let w, l;
      // a real result stands when the season is not being replayed, or the replay starts after that round
      if (m.w != null && useSleeperBracket && (!replay || roundWeeks(m.r).every((wk) => wk <= done))) { w = idx.get(m.w); l = idx.get(m.l); }
      else {
        let sa = 0, sb = 0;
        for (const wk of roundWeeks(m.r)) { sa += draw(wk, teams[a]); sb += draw(wk, teams[b]); }
        if (sa === sb) { w = seedOf[a] < seedOf[b] ? a : b; } else w = sa > sb ? a : b;
        l = w === a ? b : a;
      }
      res[m.m] = { w, l };
      if (!m.p || m.p === 1) { if (!elim[l]) elim[l] = m.r; worlds.opp[m.r][t * N + a] = b; worlds.opp[m.r][t * N + b] = a; }
      if (m.p === 1) { champion = w; runnerUp = l; }
    }
    if (champion != null) { champ[champion]++; fin[champion]++; fin[runnerUp]++; elim[champion] = 99; }
    // 0 = missed the playoffs, r = lost in round r, 9 = champion
    for (let k = 0; k < P; k++) { const ti = order[k]; worlds.elim[t * N + ti] = elim[ti] === 99 ? 9 : elim[ti]; }
    // ---- draft order: non-playoff teams worst seed first, then by playoff exit round ----
    const nonPo = order.slice(P).reverse();
    const poTeams = order.slice(0, P).sort((a, b) => (elim[a] || 0) - (elim[b] || 0) || seedOf[b] - seedOf[a]);
    [...nonPo, ...poTeams].forEach((ti, k) => { pickCt[ti][k]++; });
  }

  const out = { trials, teams, mode, chained, replay, from: done, worlds, rounds, simmedWeeks: simmed, firstWeek: firstW, regWeeks, seasonDone, usedSleeperBracket: !!useSleeperBracket && !picks, picks, byes, P, byRid: {} };
  // each round's head-to-head win chances, for showing who a picker would take (worst seed first on a tie)
  if (picks) out.winP = Object.fromEntries(rounds.map(({ r }) => [r, Array.from({ length: N }, (_, a) => Array.from({ length: N }, (_, b) => (a === b ? 0.5 : winProb(r, a, b))))]));
  teams.forEach((rid, i) => {
    out.byRid[rid] = {
      seed: Array.from(seedCt[i], (x) => x / trials),
      pick: Array.from(pickCt[i], (x) => x / trials),
      playoff: po[i] / trials, bye: bye[i] / trials, final: fin[i] / trials, champ: champ[i] / trials,
      wins: winsSum[i] / trials,
      stake: Object.fromEntries(Object.entries(stake[i]).map(([k, v]) => [k, { p: v.n / trials, po: v.po / v.n, bye: v.bye / v.n }])),
    };
  });
  return out;
}
