// What each team is expected to score, from outside the projections. Two sources:
//
//  1. The team's own history: points scored and allowed in its games so far, each adjusted for the
//     opponent it came against. Recent games count more (each week back counts DECAY as much; last
//     season counts as if it were GAP weeks further back), and every rating is pulled toward the
//     league average (RIDGE games' worth), because a handful of games is a small sample.
//  2. The betting line: total and spread turned into points for each side.
//
// The simulation starts from what the week's projections imply for each team, then moves W_HIST of
// the way toward the history number and W_LINE of the way toward the line (see calibrateGame stage 3).
// A game with no line posted (most games more than a week out) moves W_HIST_ALONE toward history.
//
// Chosen on real winners, 465 games across 2025 and 2026 (tools/evals.mjs --hist H --line L, Brier
// score, lower is better): no outside number 0.2221; history alone at 0.4, 0.2183; line alone at
// 0.8, 0.2140, at 1.0, 0.2112; mixes of the two with the line at 0.6 to 0.9, 0.2128 to 0.2146.
// The line carries nearly all of the gain. History earns its keep where there is no line, and
// next to a line it is a small hedge that scores the same within the run-to-run noise (about 0.002).
export const W_HIST = 0.15, W_LINE = 0.75, W_HIST_ALONE = 0.4;
const DECAY = 0.93, GAP = 6, RIDGE = 3, HFA = 1.6;

/**
 * cur: this season's finished weeks, oldest first, each an array of { home, away, homeScore, awayScore }.
 * prev: last season's weeks, same shape. Returns { mu, off, def, n }: league points per team-game and
 * each team's points above it on offence (off) and allowed above it on defence (def).
 */
export function teamRatings(cur = [], prev = []) {
  const obs = [];
  const add = (weeks, back) => weeks.forEach((evs, i) => { const wt = DECAY ** (back + weeks.length - 1 - i); for (const e of evs || []) if (e.homeScore != null && e.awayScore != null && e.home && e.away) obs.push({ o: e.home, d: e.away, p: e.homeScore, h: HFA / 2, wt }, { o: e.away, d: e.home, p: e.awayScore, h: -HFA / 2, wt }); });
  add(cur, 0); add(prev, cur.length + GAP);
  if (!obs.length) return null;
  const sw = obs.reduce((a, x) => a + x.wt, 0), mu = obs.reduce((a, x) => a + x.wt * x.p, 0) / sw;
  const off = {}, def = {}, n = {};
  for (const x of obs) { off[x.o] ??= 0; def[x.o] ??= 0; off[x.d] ??= 0; def[x.d] ??= 0; n[x.o] = (n[x.o] || 0) + x.wt; }
  for (let it = 0; it < 25; it++) {
    for (const [tab, mine, other] of [[off, 'o', 'd'], [def, 'd', 'o']]) {
      const num = {}, den = {};
      for (const x of obs) { const k = x[mine], rest = tab === off ? def[x[other]] : off[x[other]]; num[k] = (num[k] || 0) + x.wt * (x.p - mu - x.h - rest); den[k] = (den[k] || 0) + x.wt; }
      for (const k in tab) tab[k] = (num[k] || 0) / ((den[k] || 0) + RIDGE);
    }
  }
  return { mu, off, def, n };
}

/** Points the history expects for [home, away], or null when either team has none. */
export function historyTarget(R, home, away) {
  if (!R || R.off[home] == null || R.off[away] == null) return null;
  return [R.mu + R.off[home] + R.def[away] + HFA / 2, R.mu + R.off[away] + R.def[home] - HFA / 2];
}

/** Points the line implies for [home, away]. spread is the home team's (negative = home favoured). */
export const lineTarget = (l) => (l && l.total > 0 && Number.isFinite(l.spread) ? [l.total / 2 - l.spread / 2, l.total / 2 + l.spread / 2] : null);

/**
 * One outside target and how far to move toward it. A game with no line posted yet leans on history alone.
 * Returns { pts: [home, away], w, hist, line } or null.
 */
export function outsideTarget(hist, line, { wHist = W_HIST, wLine = W_LINE, wHistAlone = W_HIST_ALONE } = {}) {
  const parts = [[hist, line && wLine > 0 ? wHist : wHistAlone], [line, wLine]].filter(([p, w]) => p && w > 0);
  const w = parts.reduce((a, [, x]) => a + x, 0);
  if (!(w > 0)) return null;
  return { pts: [0, 1].map((i) => parts.reduce((a, [p, x]) => a + x * p[i], 0) / w), w: Math.min(1, w), hist: hist || null, line: line || null };
}
