import { mean, sd, median, sum, optimalLineup, groupBy } from './util.js';
import { loadProjections, gameStatusByTeam } from './data.js';

// Pair up a week's matchup rows. Playoff weeks fall back to the bracket.
export function weekGames(S, w) {
  const rows = S.matchups[w] || [];
  const byRid = new Map(rows.map((r) => [r.roster_id, r]));
  if (w >= S.pws) {
    const r = w - S.pws + 1;
    const games = [];
    for (const [label, br] of [['Championship bracket', S.winners], ['Toilet bowl', S.losers]]) {
      for (const m of br || []) {
        const round = S.settings.playoff_round_type === 2 ? Math.ceil(m.r) : m.r; // simplification
        if (round !== r || !m.t1 || !m.t2) continue;
        games.push({ mid: `${label}-${m.m}`, label: m.p ? `${label} · ${m.p === 1 ? 'Final' : `${m.p}${m.p === 3 ? 'rd' : 'th'} place`}` : label, a: byRid.get(m.t1) || { roster_id: m.t1, points: 0 }, b: byRid.get(m.t2) || { roster_id: m.t2, points: 0 }, winner: m.w, bracket: true });
      }
    }
    return games;
  }
  const g = groupBy(rows.filter((r) => r.matchup_id != null), (r) => r.matchup_id);
  return Object.entries(g).map(([mid, [a, b]]) => ({ mid: Number(mid), a, b })).filter((x) => x.a && x.b).sort((x, y) => x.mid - y.mid);
}

export const medianLine = (scores) => median(scores);

// Core season analytics over completed regular-season weeks.
export function computeSeason(S, players, { throughWeek } = {}) {
  const last = Math.min(throughWeek ?? S.completed, S.regEnd);
  const n = S.teams.length;
  const T = {};
  for (const t of S.teams) {
    T[t.rid] = { rid: t.rid, weeks: [], h2h: { w: 0, l: 0, t: 0 }, med: { w: 0, l: 0, t: 0 }, allPlay: { w: 0, l: 0, t: 0 }, expW: 0, pf: 0, pa: 0, maxPf: 0, posPts: {}, benchPts: 0 };
  }
  const records = [];
  for (let w = 1; w <= last; w++) {
    const rows = S.matchups[w] || [];
    if (!rows.length) continue;
    const scores = rows.map((r) => r.points || 0);
    const med = median(scores);
    for (const g of weekGames(S, w)) {
      const pa = g.a.points || 0, pb = g.b.points || 0;
      records.push({ week: w, a: g.a.roster_id, b: g.b.roster_id, pa, pb, margin: Math.abs(pa - pb), total: pa + pb });
      for (const [me, op, x, y] of [[g.a, g.b, pa, pb], [g.b, g.a, pb, pa]]) {
        const R = T[me.roster_id]; if (!R) continue;
        const res = x > y ? 'W' : x < y ? 'L' : 'T';
        R.h2h[res.toLowerCase()]++;
        const mres = S.medianGame ? (x > med ? 'W' : x < med ? 'L' : 'T') : null;
        if (mres) R.med[mres.toLowerCase()]++;
        let apw = 0, apl = 0, apt = 0;
        for (const s of scores) { if (s < x) apw++; else if (s > x) apl++; else apt++; }
        apt -= 1; // self
        R.allPlay.w += apw; R.allPlay.l += apl; R.allPlay.t += apt;
        R.expW += (apw + apt / 2) / (n - 1);
        R.pf += x; R.pa += y;
        // positional contribution of starters + optimal lineup from actual player points
        let opt = x;
        if (players) {
          (me.starters || []).forEach((pid, i) => {
            const pos = players[pid]?.pos || 'Other';
            R.posPts[pos] = (R.posPts[pos] || 0) + ((me.starters_points || [])[i] || 0);
          });
          const pool = (me.players || []).map((pid) => ({ id: pid, pos: players[pid]?.pos, fpos: players[pid]?.fpos, value: me.players_points?.[pid] || 0 }));
          opt = Math.max(x, optimalLineup(S.slots, pool).total);
        }
        R.maxPf += opt;
        R.benchPts += opt - x;
        R.weeks.push({ week: w, score: x, opp: op.roster_id, oppScore: y, res, mres, median: med, allPlayW: apw + apt / 2, optimal: opt });
      }
    }
  }
  const allWeekly = Object.values(T).flatMap((R) => R.weeks.map((x) => x.score));
  const leagueSd = sd(allWeekly) || 25;
  const leagueAvg = mean(allWeekly) || 0;
  for (const R of Object.values(T)) {
    const sc = R.weeks.map((x) => x.score);
    R.games = sc.length;
    R.avg = mean(sc); R.sd = sd(sc);
    R.high = sc.length ? Math.max(...sc) : 0; R.low = sc.length ? Math.min(...sc) : 0;
    R.last3 = mean(sc.slice(-3));
    R.allPlayPct = R.allPlay.w + R.allPlay.l + R.allPlay.t ? (R.allPlay.w + R.allPlay.t / 2) / (R.allPlay.w + R.allPlay.l + R.allPlay.t) : 0;
    R.luck = R.h2h.w + R.h2h.t / 2 - R.expW;
    R.eff = R.maxPf ? R.pf / R.maxPf : 0;
    // Shrink team volatility toward league volatility (6 weeks of prior weight).
    R.sdShrunk = Math.sqrt((R.games * R.sd ** 2 + 6 * leagueSd ** 2) / (R.games + 6));
    R.streak = (() => { let c = 0, r = null; for (let i = R.weeks.length - 1; i >= 0; i--) { const x = R.weeks[i].res; if (r == null) r = x; if (x !== r) break; c++; } return r ? `${c}${r}` : ''; })();
  }
  // Power score: 40% all-play win%, 30% points per game, 30% last-3 average (as z-scores → 0–100).
  const z = (key) => { const v = Object.values(T).map((R) => R[key]); const m = mean(v), s = sd(v) || 1; return (x) => (x - m) / s; };
  const zA = z('allPlayPct'), zP = z('avg'), zL = z('last3');
  for (const R of Object.values(T)) R.power = 50 + 10 * (0.4 * zA(R.allPlayPct) + 0.3 * zP(R.avg) + 0.3 * zL(R.last3));
  Object.values(T).sort((a, b) => b.power - a.power).forEach((R, i) => { R.powerRank = i + 1; });

  const recs = {
    high: [...records.flatMap((g) => [{ week: g.week, rid: g.a, score: g.pa, opp: g.b }, { week: g.week, rid: g.b, score: g.pb, opp: g.a }])].sort((a, b) => b.score - a.score),
    blowouts: [...records].sort((a, b) => b.margin - a.margin),
    closest: [...records].sort((a, b) => a.margin - b.margin),
  };
  return { T, last, leagueSd, leagueAvg, records, recs };
}

// Projection + live context for one week: per team expected final score and spread.
export async function projectWeek(S, players, A, w, { useStarters = true } = {}) {
  const [proj, status] = await Promise.all([loadProjections(S, w), gameStatusByTeam(S.season, w)]);
  const rows = S.matchups[w] || [];
  const out = {};
  for (const t of S.teams) {
    const row = rows.find((r) => r.roster_id === t.rid);
    const R = A.T[t.rid];
    const roster = (row?.players?.length ? row.players : t.players).filter((p) => !t.reserve.includes(p) || (row?.starters || []).includes(p));
    const opt = optimalLineup(S.slots, roster.map((pid) => ({ id: pid, pos: players[pid]?.pos, fpos: players[pid]?.fpos, value: proj[pid]?.pts || 0 })));
    const starters = row?.starters?.filter((x) => x && x !== '0') || [];
    const lineup = useStarters && starters.length ? row.starters : opt.lineup.map((x) => x.id);
    let locked = 0, remaining = 0, projTotal = 0;
    const detail = [];
    lineup.forEach((pid, i) => {
      const p = players[pid];
      const pp = proj[pid]?.pts || 0;
      const actual = row?.players_points?.[pid] ?? 0;
      const st = (p?.team ? status[p.team] : undefined) || (pp > 0 ? 'pre_game' : undefined);
      // pre_game: full projection still to come; in_game: assume half remains; complete or bye: nothing.
      let rem = st === 'pre_game' ? pp : st === 'in_game' ? pp * 0.5 : 0;
      if (!pid || pid === '0') rem = 0;
      const isLocked = st === 'complete' || st === 'in_game';
      locked += isLocked ? actual : 0;
      remaining += rem;
      projTotal += pp;
      detail.push({ pid, slot: S.starterSlots[i], proj: pp, actual: isLocked ? actual : null, status: st || 'bye', opp: proj[pid]?.opp });
    });
    const remShare = projTotal > 0 ? remaining / projTotal : 0;
    // Blend projection with season form for the remaining portion.
    const formAdj = R && R.games ? remShare * 0.35 * (R.avg - projTotal) : 0;
    const mean = locked + remaining + (useStarters ? formAdj : 0);
    const spread = (R?.sdShrunk || A.leagueSd) * Math.sqrt(Math.max(remShare, 0));
    out[t.rid] = { mean, sd: spread, locked, remaining, projTotal, optimal: opt.total, detail, remShare };
  }
  return out;
}

// Future (not yet started) week: mean blends optimal projected lineup with season average.
export async function projectFutureWeek(S, players, A, w) {
  const proj = await loadProjections(S, w);
  const out = {};
  for (const t of S.teams) {
    const R = A.T[t.rid];
    const pool = t.players.filter((p) => !t.reserve.includes(p)).map((pid) => ({ id: pid, pos: players[pid]?.pos, fpos: players[pid]?.fpos, value: proj[pid]?.pts || 0 }));
    const opt = optimalLineup(S.slots, pool).total;
    const m = opt > 0 ? 0.6 * opt + 0.4 * (R?.avg || opt) : (R?.avg || A.leagueAvg);
    out[t.rid] = { mean: m, sd: R?.sdShrunk || A.leagueSd, optimal: opt };
  }
  return out;
}

export { sum };
