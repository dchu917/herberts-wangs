// Historic equity: each player's share of his team's targets, carries and red-zone work in the games
// he has played for that team. The simulation takes how MUCH a team throws and runs from the week's
// projections. WHO gets the ball is half this record and half the projected shares (EQUITY_W): the
// record knows what a player has really been given, the projection knows this week's news (a role
// that just changed, a starter back from injury).
//
// Scored on every real player-game of 2025 and 2026 (tools/evals.mjs --equity, average miss, lower
// is better): projected shares only 1.874 / 1.855, history only 1.886 / 1.861, half and half
// 1.868 / 1.855. Half was best or tied for best in both seasons.
//
// Recent games count more (each week back counts DECAY as much; last season counts as if it were
// GAP weeks further back). A player with little history on this team (a rookie, a trade, a new role)
// leans on his projected share instead: history gets n / (n + K) of the weight, n being his games
// on the team after the recency discount. Who is available this week still comes from the projections:
// a player without one gets nothing and his share is spread over the teammates who play.
const DECAY = 0.85, GAP = 4, K = 1, RZ_PRIOR = 5;
export const EQUITY_W = 0.5;
const num = (v) => (Number.isFinite(v) ? v : 0);

/**
 * cur: this season's weekly stat rows, weeks 1..through (array of arrays). prev: last season's 18 weeks.
 * Returns Map `${pid}|${team}` -> { n, tgt, car, rzT, rzC }.
 *
 * model 'ctx' (the default): shares that know who else was on the field. A raw average share misleads
 * when the company changes: a backup who started three games while the starter was hurt looks like a
 * 40% back on the day the starter returns. So each player gets a strength, fitted so that in every
 * past game his share of the work is his strength divided by the summed strengths of the teammates
 * who played that day. The fit explains both kinds of game at once (the backup's 80% without the
 * starter and his 10% beside him), and this week's share is his strength over the strengths of the
 * players who are active this week. Strengths are scaled to add up to 1 per team.
 * model 'raw': each player's plain average share in the games he played.
 */
export function buildEquity(cur, prev = [], { model = 'ctx', decay = DECAY } = {}) {
  const through = cur.length, games = []; // one entry per team-week: { wt, rows: [{ key, tgt, car, rzT, rzC }], tot }
  const add = (rows, wt) => {
    if (!rows?.length) return;
    const by = {};
    for (const r of rows) {
      const s = r.stats; if (!r.team || !s) continue;
      const G = (by[r.team] ||= { team: r.team, wt, rows: [], tot: { tgt: 0, car: 0, rzT: 0, rzC: 0 } });
      // team totals count everyone (a quarterback's targets are nobody's, his carries are his own)
      G.tot.tgt += num(s.rec_tgt); G.tot.rzT += num(s.rec_rz_tgt);
      if (r.player?.position === 'QB') continue;
      G.tot.car += num(s.rush_att); G.tot.rzC += num(s.rush_rz_att);
      if (!(num(s.off_snp) > 0 || num(s.gp) > 0)) continue;
      G.rows.push({ key: `${r.player_id}|${r.team}`, tgt: num(s.rec_tgt), car: num(s.rush_att), rzT: num(s.rec_rz_tgt), rzC: num(s.rush_rz_att) });
    }
    for (const G of Object.values(by)) if (G.rows.length) games.push(G);
  };
  cur.forEach((rows, i) => add(rows, decay ** (through - 1 - i)));
  prev.forEach((rows, i) => add(rows, decay ** (through + GAP + (prev.length - 1 - i))));
  const out = new Map(), nOf = new Map();
  for (const G of games) for (const r of G.rows) nOf.set(r.key, (nOf.get(r.key) || 0) + G.wt);
  if (model === 'raw') {
    const acc = new Map();
    for (const G of games) for (const r of G.rows) {
      let a = acc.get(r.key); if (!a) acc.set(r.key, (a = { tgt: 0, T: 0, car: 0, C: 0, rzT: 0, RT: 0, rzC: 0, RC: 0 }));
      a.tgt += G.wt * r.tgt; a.T += G.wt * G.tot.tgt; a.car += G.wt * r.car; a.C += G.wt * G.tot.car; a.rzT += G.wt * r.rzT; a.RT += G.wt * G.tot.rzT; a.rzC += G.wt * r.rzC; a.RC += G.wt * G.tot.rzC;
    }
    for (const [key, a] of acc) {
      const tgt = a.T ? a.tgt / a.T : 0, car = a.C ? a.car / a.C : 0;
      // red-zone looks are few, so they start from the player's overall share
      out.set(key, { n: nOf.get(key), tgt, car, rzT: (a.rzT + RZ_PRIOR * tgt) / (a.RT + RZ_PRIOR), rzC: (a.rzC + RZ_PRIOR * car) / (a.RC + RZ_PRIOR) });
    }
    return out;
  }
  // Fit the strengths one team and one kind of work at a time. Repeating
  //   strength = (his work, all games) / sum over his games of (work shared out that day / strengths present that day)
  // climbs to the best fit of "share = strength / strengths present". prior: [strengths, weight] pulls a
  // thin record (red-zone work) toward the player's overall strength.
  const byTeam = {};
  for (const G of games) (byTeam[G.team] ||= []).push(G);
  const fit = (gs, k, prior = null) => {
    const keys = [...new Set(gs.flatMap((G) => G.rows.map((r) => r.key)))], th = Object.fromEntries(keys.map((key) => [key, 1 / keys.length]));
    const got = {}; let all = 0;
    for (const G of gs) for (const r of G.rows) { got[r.key] = (got[r.key] || 0) + G.wt * r[k]; all += G.wt * r[k]; }
    if (!(all > 0)) return prior ? prior[0] : Object.fromEntries(keys.map((key) => [key, 0]));
    for (let it = 0; it < 60; it++) {
      const den = {};
      for (const G of gs) {
        const shared = G.rows.reduce((a, r) => a + r[k], 0); if (!shared) continue;
        const S = G.rows.reduce((a, r) => a + th[r.key], 0) || 1e-9;
        for (const r of G.rows) den[r.key] = (den[r.key] || 0) + G.wt * shared / S;
      }
      let sum = 0;
      for (const key of keys) { const p = prior ? prior[1] : 0; th[key] = ((got[key] || 0) + p * (prior ? prior[0][key] || 0 : 0)) / ((den[key] || 0) + p + 1e-9); sum += th[key]; }
      for (const key of keys) th[key] = sum > 0 ? th[key] / sum : 0;
    }
    return th;
  };
  for (const gs of Object.values(byTeam)) {
    const tgt = fit(gs, 'tgt'), car = fit(gs, 'car'), rzT = fit(gs, 'rzT', [tgt, RZ_PRIOR]), rzC = fit(gs, 'rzC', [car, RZ_PRIOR]);
    for (const key of Object.keys(tgt)) out.set(key, { n: nOf.get(key), tgt: tgt[key], car: car[key], rzT: rzT[key], rzC: rzC[key] });
  }
  return out;
}

/**
 * rows: the week's engine rows ({ pid, pos, team, s: projected stats }). Returns new rows whose
 * targets, catches, yards, carries and touchdowns follow historic equity. Team totals, each
 * player's catch rate and yards per catch or carry, and everything about quarterbacks stay as projected.
 * weight: 1 = history only, 0 = projections untouched (default EQUITY_W).
 */
export function applyEquity(rows, eq, { weight = EQUITY_W } = {}) {
  if (!eq?.size || !weight) return rows;
  const byTeam = {};
  rows.forEach((r, i) => { if (r.pos !== 'QB' && r.team) (byTeam[r.team] ||= []).push(i); });
  const out = rows.map((r) => r);
  const share = (idx, proj, hist) => {
    const P = idx.reduce((a, i) => a + proj(i), 0); if (!(P > 0)) return null;
    const raw = idx.map((i) => { const e = eq.get(`${rows[i].pid}|${rows[i].team}`), lam = e ? weight * e.n / (e.n + K) : 0; return lam * (e ? hist(e) : 0) + (1 - lam) * proj(i) / P; });
    const sum = raw.reduce((a, v) => a + v, 0);
    return { P, sh: raw.map((v) => (sum > 0 ? v / sum : 0)) };
  };
  for (const all of Object.values(byTeam)) {
    const st = (i, k) => num(rows[i].s?.[k]);
    const edit = (i) => (out[i] === rows[i] ? (out[i] = { ...rows[i], s: { ...rows[i].s } }) : out[i]).s;
    const rec = all.filter((i) => st(i, 'rec_tgt') >= 0.2), run = all.filter((i) => st(i, 'rush_att') >= 0.2);
    const t = share(rec, (i) => st(i, 'rec_tgt'), (e) => e.tgt);
    if (t) rec.forEach((i, j) => { const f = t.P * t.sh[j] / st(i, 'rec_tgt'), s = edit(i); s.rec_tgt = st(i, 'rec_tgt') * f; s.rec = st(i, 'rec') * f; s.rec_yd = st(i, 'rec_yd') * f; });
    const td = share(rec, (i) => st(i, 'rec_td'), (e) => 0.6 * e.rzT + 0.4 * e.tgt);
    if (td) rec.forEach((i, j) => { edit(i).rec_td = td.P * td.sh[j]; });
    const c = share(run, (i) => st(i, 'rush_att'), (e) => e.car);
    if (c) run.forEach((i, j) => { const f = c.P * c.sh[j] / st(i, 'rush_att'), s = edit(i); s.rush_att = st(i, 'rush_att') * f; s.rush_yd = st(i, 'rush_yd') * f; });
    const rtd = share(run, (i) => st(i, 'rush_td'), (e) => 0.75 * e.rzC + 0.25 * e.car);
    if (rtd) run.forEach((i, j) => { edit(i).rush_td = rtd.P * rtd.sh[j]; });
  }
  return out;
}
