// Analysis of the simulated "worlds".
//
// A world is one complete version of the rest of the season: it takes one
// play-by-play simulation of every remaining week's NFL games (the same one for
// every fantasy team, so shared and opposing NFL players line up), settles the
// regular season, seeds the bracket and plays it out. sim.js records each world;
// everything here is counting over those records. No new randomness is drawn.

const quant = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))] : 0);
const sumOf = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };

/** "Final", "Semifinal", "Quarterfinal" for a bracket round number. */
export function roundName(sim, r) {
  const k = sim.rounds.length - sim.rounds.findIndex((x) => x.r === r);
  return k === 1 ? 'Final' : k === 2 ? 'Semifinal' : k === 3 ? 'Quarterfinal' : `Round ${r}`;
}

/** Per-team odds, seed-by-seed breakdown, opponents by round, and the most common finals. */
export function worldStats(sim) {
  const { worlds: W, teams, P, byes, rounds } = sim, { n, N } = W;
  const finalR = rounds[rounds.length - 1]?.r, semiR = rounds[rounds.length - 2]?.r;
  const T = teams.map((rid, i) => ({
    rid, i, hist: new Float64Array(80), po: 0, bye: 0, semi: 0, fin: 0, champ: 0,
    seeds: Array.from({ length: N }, () => ({ n: 0, champ: 0, played: {}, won: {}, opp: {} })),
    opp: Object.fromEntries(rounds.map(({ r }) => [r, new Map()])),
  }));
  const finals = new Map();
  for (let t = 0; t < n; t++) {
    const o = t * N;
    for (let i = 0; i < N; i++) {
      const X = T[i], sd = W.seed[o + i], e = W.elim[o + i];
      X.hist[Math.min(79, W.wins2[o + i])]++;
      const S = X.seeds[sd - 1]; S.n++;
      if (sd > P) continue;
      X.po++; if (sd <= byes) X.bye++;
      if (e === 9) { X.champ++; S.champ++; }
      for (const { r } of rounds) {
        const b = W.opp[r][o + i]; if (b < 0) continue;
        const won = e > r;
        S.played[r] = (S.played[r] || 0) + 1; if (won) S.won[r] = (S.won[r] || 0) + 1;
        const so = (S.opp[r] ||= new Map()); so.set(b, (so.get(b) || 0) + 1);
        let m = X.opp[r].get(b); if (!m) X.opp[r].set(b, (m = { n: 0, w: 0 })); m.n++; if (won) m.w++;
        if (r === semiR) X.semi++;
        if (r === finalR) { X.fin++; if (i < b) { const k = i * N + b; let f = finals.get(k); if (!f) finals.set(k, (f = { a: i, b, n: 0, aw: 0 })); f.n++; if (won) f.aw++; } }
      }
    }
  }
  const byRid = {};
  for (const X of T) {
    let acc = 0, mean = 0, p10 = null, p90 = null;
    for (let k = 0; k < 80; k++) { mean += (k / 2) * X.hist[k]; acc += X.hist[k]; if (p10 == null && acc >= 0.1 * n) p10 = k / 2; if (p90 == null && acc >= 0.9 * n) p90 = k / 2; }
    byRid[X.rid] = {
      rid: X.rid, playoff: X.po / n, bye: X.bye / n, semi: X.semi / n, final: X.fin / n, champ: X.champ / n, champIfIn: X.po ? X.champ / X.po : null,
      wins: mean / n, winsP10: p10, winsP90: p90, seedProbs: X.seeds.map((s) => s.n / n),
      bySeed: X.seeds.map((s, k) => ({
        seed: k + 1, reach: s.n / n, title: s.n ? s.champ / s.n : null, final: s.n ? (s.played[finalR] || 0) / s.n : null,
        rounds: Object.fromEntries(rounds.map(({ r }) => [r, { played: s.n ? (s.played[r] || 0) / s.n : 0, win: s.played[r] ? (s.won[r] || 0) / s.played[r] : null,
          opp: s.opp[r] ? [...s.opp[r]].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([b, c]) => ({ rid: teams[b], share: c / s.played[r] })) : [] }])),
      })).filter((s) => s.seed <= P && s.reach > 0),
      meets: Object.fromEntries(rounds.map(({ r }) => [r, [...X.opp[r]].map(([b, m]) => ({ rid: teams[b], meet: m.n / n, win: m.w / m.n, n: m.n })).sort((a, b) => b.meet - a.meet)])),
    };
  }
  return { byRid, n, finals: [...finals.values()].sort((a, b) => b.n - a.n).map((f) => ({ a: teams[f.a], b: teams[f.b], p: f.n / n, aWin: f.aw / f.n })) };
}

/** Chance each team outscores each other team in one week: share of that week's simulations. */
export function weekMatrix(ws) {
  const N = ws.N, h = {};
  for (const a of ws.teams) {
    h[a.rid] = {};
    for (const b of ws.teams) {
      if (a === b) continue;
      let c = 0; for (let i = 0; i < N; i++) { const x = a.score[i], y = b.score[i]; if (x > y || (x === y && i % 2 === 0)) c++; }
      h[a.rid][b.rid] = c / N;
    }
  }
  return h;
}

/** Average score in simulations where no starter sat or left early, minus the overall average: points lost to injuries. */
export function injuryCost(ws) {
  const out = {};
  for (const x of ws.teams) {
    let a = 0, k = 0; for (let i = 0; i < ws.N; i++) if (!x.hit[i]) { a += x.score[i]; k++; }
    out[x.rid] = k >= 30 ? a / k - x.mean : null;
  }
  return out;
}

/**
 * How few players each fantasy team's week rides on. A starter's share of the team's swing is
 * cov(his points, team total) / var(team total), which adds up to about 100% across the lineup.
 * weight(rid) says how likely each other team is to be a playoff opponent.
 */
export function dependency(ws, weight = () => 1) {
  const N = ws.N;
  return ws.teams.map((x) => {
    const tot = x.score, mT = x.mean;
    let vT = 0; for (let i = 0; i < N; i++) vT += (tot[i] - mT) ** 2; vT /= N;
    const parts = x.starters.map((s) => {
      const a = ws.pts.subarray(s.ix * N, (s.ix + 1) * N);
      let m = 0; for (let i = 0; i < N; i++) m += a[i]; m /= N;
      let c = 0; for (let i = 0; i < N; i++) c += (a[i] - m) * (tot[i] - mT); c /= N;
      return { pid: s.pid, ix: s.ix, mean: m, share: vT > 0 ? c / vT : 0, a };
    }).sort((p, q) => q.share - p.share);
    const pos = parts.map((p) => Math.max(0, p.share)), sp = sumOf(pos) || 1, w = pos.map((v) => v / sp);
    let k50 = 0, acc = 0; for (const v of w) { k50++; acc += v; if (acc >= 0.5) break; }
    const top = parts.slice(0, 3), t3 = new Float32Array(N);
    for (const p of top) for (let i = 0; i < N; i++) t3[i] += p.a[i];
    const s3 = Float32Array.from(t3).sort(), lo = quant(s3, 0.25), hi = quant(s3, 0.75);
    const others = ws.teams.filter((b) => b !== x).map((b) => ({ b, w: weight(b.rid) }));
    const wSum = sumOf(others.map((o) => o.w)) || 1;
    const field = (keep) => {
      let num = 0;
      for (const { b, w: wb } of others) {
        if (!wb) continue;
        let c = 0, k = 0; for (let i = 0; i < N; i++) if (keep(i)) { k++; if (tot[i] > b.score[i]) c++; }
        num += wb * (k ? c / k : 0);
      }
      return num / wSum;
    };
    return {
      rid: x.rid, mean: x.mean, sd: x.sd, nEff: 1 / (sumOf(w.map((v) => v * v)) || 1), top1: w[0] || 0, top3: (w[0] || 0) + (w[1] || 0) + (w[2] || 0), k50,
      parts: parts.map(({ a, ...p }) => p), top: top.map((p) => p.pid),
      win: field(() => true), bust: field((i) => t3[i] <= lo), boom: field((i) => t3[i] >= hi),
    };
  });
}

/**
 * For every starter: his fantasy team's playoff and title odds in the worlds where his points over
 * the remaining weeks land in his bottom quarter, and in his top quarter.
 */
export function leverage(sim, wsBy) {
  const W = sim.worlds, { n, N } = W, P = sim.P, first = wsBy[sim.weeks[0]], rows = [];
  if (!first || first.empty) return rows;
  const dep = new Map(dependency(first).map((d) => [d.rid, d]));
  for (const x of first.teams) {
    const ti = sim.teams.indexOf(x.rid); if (ti < 0) continue;
    for (const s of x.starters) {
      const total = new Float32Array(n);
      for (const w of sim.weeks) {
        const ws = wsBy[w]; if (!ws || ws.empty) continue;
        const ix = ws.idxOf.get(s.pid); if (ix == null) continue;
        const pk = W.pick[w], base = ix * ws.N, pts = ws.pts;
        for (let t = 0; t < n; t++) total[t] += pts[base + pk[t]];
      }
      const sorted = Float32Array.from(total).sort(), lo = quant(sorted, 0.25), hi = quant(sorted, 0.75);
      let nb = 0, cb = 0, pb = 0, nt = 0, ct = 0, pt = 0;
      for (let t = 0; t < n; t++) {
        const v = total[t], e = W.elim[t * N + ti], inPo = W.seed[t * N + ti] <= P;
        if (v <= lo) { nb++; if (e === 9) cb++; if (inPo) pb++; }
        if (v >= hi) { nt++; if (e === 9) ct++; if (inPo) pt++; }
      }
      const a = first.pts.subarray(s.ix * first.N, (s.ix + 1) * first.N), a0 = Float32Array.from(a).sort();
      let m = 0, v2 = 0, big = 0; for (let i = 0; i < a.length; i++) { m += a[i]; if (a[i] >= 20) big++; } m /= a.length;
      for (let i = 0; i < a.length; i++) v2 += (a[i] - m) ** 2;
      rows.push({ pid: s.pid, rid: x.rid, mean: m, sd: Math.sqrt(v2 / a.length), p10: quant(a0, 0.1), p90: quant(a0, 0.9), p20: big / a.length,
        share: dep.get(x.rid)?.parts.find((p) => p.pid === s.pid)?.share ?? 0,
        chBust: nb ? cb / nb : 0, chBoom: nt ? ct / nt : 0, poBust: nb ? pb / nb : 0, poBoom: nt ? pt / nt : 0 });
    }
  }
  return rows;
}

/** Share of simulations where `score` beats the league median, with that team's score swapped in. */
export function beatMedian(ws, rid, score) {
  const N = ws.N, others = ws.teams.filter((x) => x.rid !== rid).map((x) => x.score), tmp = new Float32Array(others.length + 1);
  let c = 0;
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < others.length; k++) tmp[k] = others[k][i];
    tmp[others.length] = score[i]; tmp.sort();
    const m = tmp.length >> 1, med = tmp.length % 2 ? tmp[m] : (tmp[m - 1] + tmp[m]) / 2;
    if (score[i] > med) c++;
  }
  return c / N;
}
export const beats = (a, b, keep) => { let c = 0, k = 0; for (let i = 0; i < a.length; i++) if (!keep || keep(i)) { k++; if (a[i] > b[i] || (a[i] === b[i] && i % 2 === 0)) c++; } return k ? c / k : 0; };

/**
 * Lineups a manager could start in one week: the lineup the simulation uses, the highest-projected
 * one, every single swap with a bench player who fits the slot, and pairs of the better swaps.
 * rank(score) orders single swaps when choosing which to pair up.
 */
export function lineupOptions(ws, rid, rank) {
  const tools = ws.lineupTools(rid), x = ws.byRid.get(Number(rid));
  if (!tools || !x) return null;
  const cur = x.lineup, proj = new Map(tools.pool.map((p) => [p.pid, p])), seen = new Set(), out = [];
  const add = (lineup, swaps) => {
    const key = [...lineup].filter(Boolean).sort().join();
    if (seen.has(key)) return null; seen.add(key);
    const ev = tools.score(lineup), s = Float32Array.from(ev.score).sort();
    let m = 0; for (let i = 0; i < ev.score.length; i++) m += ev.score[i]; m /= ev.score.length;
    let v = 0; for (let i = 0; i < ev.score.length; i++) v += (ev.score[i] - m) ** 2;
    const o = { lineup, swaps, score: ev.score, mean: m, sd: Math.sqrt(v / ev.score.length), p10: quant(s, 0.1), p90: quant(s, 0.9), sleeper: ev.sleeper };
    out.push(o); return o;
  };
  const base = add(cur, []); base.base = true; base.src = x.lineupSrc;
  const best = tools.bestFrom(cur);
  const diff = best.map((pid, si) => (pid && pid !== cur[si] && !cur.includes(pid) ? { si, in: pid } : null)).filter(Boolean);
  if (diff.length) {
    const outs = cur.filter((pid) => pid && pid !== '0' && !best.includes(pid));
    const o = add(best, diff.map((d, k) => ({ ...d, out: outs[k] ?? cur[d.si] }))); if (o) o.chalk = true;
  } else base.chalk = true;
  const bench = tools.pool.filter((p) => !cur.includes(p.pid) && !p.locked && p.proj >= 3);
  const singles = [];
  cur.forEach((pid, si) => {
    if (!pid || pid === '0' || tools.isLocked(pid)) return; // already played: cannot be swapped out
    const mine = proj.get(pid)?.proj || 0;
    for (const b of bench) {
      if (!tools.fits(tools.slots[si], b.pid) || b.proj < 0.45 * mine) continue;
      const l = cur.slice(); l[si] = b.pid;
      const o = add(l, [{ si, in: b.pid, out: pid }]); if (o) singles.push(o);
    }
  });
  if (rank) {
    const best = singles.map((o) => ({ o, r: rank(o.score) })).sort((a, b) => b.r - a.r).slice(0, 6).map((z) => z.o);
    for (let i = 0; i < best.length; i++) for (let j = i + 1; j < best.length; j++) {
      const a = best[i].swaps[0], b = best[j].swaps[0];
      if (a.si === b.si || a.in === b.in) continue;
      const l = cur.slice(); l[a.si] = a.in; l[b.si] = b.in;
      add(l, [a, b]);
    }
  }
  return { options: out, base, nSingles: singles.length };
}

/** One world, spelled out: each remaining week's scores, the final seeds and the bracket. */
export function describeWorld(sim, t, games, actual) {
  const W = sim.worlds, N = W.N, o = t * N, teams = sim.teams;
  const scoreOf = (w, rid) => { const d = sim.dists[w]?.[rid]; if (!d) return actual?.(w, rid) ?? 0; return d.score?.length ? d.score[W.pick[w][t]] : d.mean ?? 0; };
  const reg = sim.regWeeks.map((w) => {
    const sc = teams.map((rid) => scoreOf(w, rid)), sorted = [...sc].sort((a, b) => b - a), h = N / 2;
    return { w, median: (sorted[h - 1] + sorted[h]) / 2, games: (games[w] || []).map(([a, b]) => ({ a, b, sa: scoreOf(w, a), sb: scoreOf(w, b) })) };
  });
  const seeds = teams.map((rid, i) => ({ rid, seed: W.seed[o + i], wins: W.wins2[o + i] / 2 })).sort((a, b) => a.seed - b.seed);
  const bracket = sim.rounds.map(({ r, weeks }) => {
    const ms = [];
    for (let i = 0; i < N; i++) {
      const b = W.opp[r][o + i]; if (b < 0 || b < i) continue;
      const sa = weeks.reduce((s, w) => s + scoreOf(w, teams[i]), 0), sb = weeks.reduce((s, w) => s + scoreOf(w, teams[b]), 0);
      const aWon = W.elim[o + i] > r;
      ms.push({ a: teams[i], b: teams[b], sa, sb, seedA: W.seed[o + i], seedB: W.seed[o + b], winner: aWon ? teams[i] : teams[b] });
    }
    return { r, weeks, matches: ms.sort((x, y) => Math.min(x.seedA, x.seedB) - Math.min(y.seedA, y.seedB)) };
  });
  let champion = null; for (let i = 0; i < N; i++) if (W.elim[o + i] === 9) champion = teams[i];
  return { t, reg, seeds, bracket, champion };
}

/**
 * How the previous week shows up in the next one, counted across every world: of the players who had a
 * normal week, sat out, or left early in week A, the share who sit out week B (and, of those who
 * play, the share who leave early). Players projected for at least `minProj` points in week B.
 */
export function carryOver(wsA, wsB, posOf, minProj = 5) {
  if (!wsA || !wsB || wsA.empty || wsB.empty || wsA.N !== wsB.N) return null;
  const N = wsA.N, ixA = new Map(); wsA.W.players.forEach((p, i) => { if (p.pid) ixA.set(p.pid, i); });
  const mk = () => [0, 1, 2].map(() => ({ n: 0, sit: 0, exit: 0 })), by = { ALL: mk() };
  wsB.W.players.forEach((p, ib) => {
    if (!p.pid || !(p.projPts >= minProj) || !ixA.has(p.pid)) return;
    const a = ixA.get(p.pid) * N, b = ib * N, pos = posOf(p.pid) || p.pos;
    for (const k of ['ALL', pos]) {
      const c = (by[k] ||= mk());
      for (let i = 0; i < N; i++) { const s = c[wsA.fl[a + i]], f = wsB.fl[b + i]; s.n++; if (f === 1) s.sit++; else if (f === 2) s.exit++; }
    }
  });
  const out = {};
  for (const [k, c] of Object.entries(by)) out[k] = c.map((s) => ({ n: s.n / N, sit: s.n ? s.sit / s.n : null, exit: s.n - s.sit ? s.exit / (s.n - s.sit) : null }));
  return out;
}

/** The fantasy starters who sat out or left early in world t, week by week, and whether it carried over from the week before. */
export function worldInjuries(sim, wsBy, t) {
  const W = sim.worlds, prev = new Map(), out = [];
  for (const w of sim.weeks) {
    const ws = wsBy[w]; if (!ws || ws.empty || !ws.N) continue;
    const i = W.pick[w][t] % ws.N, list = [], now = new Map();
    for (const tm of ws.teams) for (const s of tm.starters || []) {
      const f = ws.fl[s.ix * ws.N + i]; if (!f) continue;
      now.set(s.pid, f); list.push({ pid: s.pid, rid: tm.rid, f, was: prev.get(s.pid) || 0, proj: ws.W.players[s.ix]?.projPts || 0 });
    }
    // everyone hurt this week, starter or not, so next week can tell who was already out
    prev.clear(); ws.W.players.forEach((p, ix) => { const f = p.pid ? ws.fl[ix * ws.N + i] : 0; if (f) prev.set(p.pid, f); });
    out.push({ w, list: list.sort((a, b) => b.proj - a.proj) });
  }
  return out;
}
