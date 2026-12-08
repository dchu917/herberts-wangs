import { rng } from './util.js';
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
function fromSleeper(br) {
  return br.map((x) => ({
    m: x.m, r: x.r, p: x.p,
    t1: x.t1 ? { rid: x.t1 } : x.t1_from, t2: x.t2 ? { rid: x.t2 } : x.t2_from,
    w: x.w ?? null, l: x.l ?? null,
  }));
}

/**
 * Monte Carlo over the rest of the regular season and the championship bracket.
 * dists[w][rid] = { mean, sd } for every week still to be played.
 */
export function simulate(S, A, dists, { trials = 20000, seed = 20261208 } = {}) {
  const R = rng(seed);
  const teams = S.teams.map((t) => t.rid);
  const N = teams.length;
  const idx = new Map(teams.map((r, i) => [r, i]));
  const baseW = teams.map((r) => { const t = S.teamById.get(r); return t.wins + t.ties / 2; });
  const basePF = teams.map((r) => S.teamById.get(r).fpts);
  const regWeeks = [];
  for (let w = S.completed + 1; w <= S.regEnd; w++) regWeeks.push(w);
  const pairs = Object.fromEntries(regWeeks.map((w) => [w, weekGames(S, w).map((g) => [idx.get(g.a.roster_id), idx.get(g.b.roster_id)])]));
  const P = Math.min(S.nPlayoff, N);
  const seasonDone = regWeeks.length === 0;
  const useSleeperBracket = seasonDone && S.winners?.length && S.winners.some((m) => m.t1 || m.t2);
  const bracket = useSleeperBracket ? fromSleeper(S.winners) : template(P);
  const roundWeeks = (r) => {
    const t = S.settings.playoff_round_type;
    if (t === 2) return [S.pws + (r - 1) * 2, S.pws + (r - 1) * 2 + 1];
    const w = S.pws + r - 1;
    const maxR = Math.max(...bracket.map((m) => m.r));
    return t === 1 && r === maxR ? [w, w + 1] : [w];
  };
  const draw = (w, rid) => {
    // Already-scored weeks (e.g. a finished playoff round) use the actual score.
    if (w <= S.completed) { const row = (S.matchups[w] || []).find((x) => x.roster_id === rid); return row?.points || 0; }
    const d = dists[w]?.[rid];
    if (!d) return 0;
    return Math.max(0, d.mean + d.sd * R.normal());
  };

  const seedCt = teams.map(() => new Float64Array(N));
  const pickCt = teams.map(() => new Float64Array(N));
  const po = new Float64Array(N), bye = new Float64Array(N), fin = new Float64Array(N), champ = new Float64Array(N), winsSum = new Float64Array(N);
  const firstW = regWeeks[0];
  const stake = teams.map(() => ({}));
  const byes = P === 6 ? 2 : 0;
  const order = new Array(N);

  for (let t = 0; t < trials; t++) {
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
    order.forEach((ti, k) => { seedOf[ti] = k + 1; seedCt[ti][k]++; });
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
    for (const m of [...bracket].sort((a, b) => a.r - b.r || a.m - b.m)) {
      const a = sideTeam(m.t1), b = sideTeam(m.t2);
      if (a == null || b == null) continue;
      let w, l;
      if (m.w != null && useSleeperBracket) { w = idx.get(m.w); l = idx.get(m.l); }
      else {
        let sa = 0, sb = 0;
        for (const wk of roundWeeks(m.r)) { sa += draw(wk, teams[a]); sb += draw(wk, teams[b]); }
        if (sa === sb) { w = seedOf[a] < seedOf[b] ? a : b; } else w = sa > sb ? a : b;
        l = w === a ? b : a;
      }
      res[m.m] = { w, l };
      if (!m.p || m.p === 1) { if (!elim[l]) elim[l] = m.r; }
      if (m.p === 1) { champion = w; runnerUp = l; }
    }
    if (champion != null) { champ[champion]++; fin[champion]++; fin[runnerUp]++; elim[champion] = 99; }
    // ---- draft order: non-playoff teams worst seed first, then by playoff exit round ----
    const nonPo = order.slice(P).reverse();
    const poTeams = order.slice(0, P).sort((a, b) => (elim[a] || 0) - (elim[b] || 0) || seedOf[b] - seedOf[a]);
    [...nonPo, ...poTeams].forEach((ti, k) => { pickCt[ti][k]++; });
  }

  const out = { trials, teams, firstWeek: firstW, regWeeks, seasonDone, usedSleeperBracket: !!useSleeperBracket, byes, P, byRid: {} };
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
