// Historic equity: each player's share of his team's targets, carries and red-zone work in the games
// he has played for that team. The simulation takes how MUCH a team throws and runs from the week's
// projections, and takes WHO gets the ball from this record: a player's projected targets, carries
// and touchdowns are replaced by the team's projected totals times his historic share.
//
// Recent games count more (each week back counts DECAY as much; last season counts as if it were
// GAP weeks further back). A player with little history on this team (a rookie, a trade, a new role)
// leans on his projected share instead: history gets n / (n + K) of the weight, n being his games
// on the team after the recency discount. Who is available this week still comes from the projections:
// a player without one gets nothing and his share is spread over the teammates who play.
const DECAY = 0.85, GAP = 4, K = 1, RZ_PRIOR = 5;
const num = (v) => (Number.isFinite(v) ? v : 0);

/**
 * cur: this season's weekly stat rows, weeks 1..through (array of arrays). prev: last season's 18 weeks.
 * Returns Map `${pid}|${team}` -> { n, tgt, car, rzT, rzC } (shares of the team's totals, 0..1).
 */
export function buildEquity(cur, prev = []) {
  const acc = new Map(), through = cur.length;
  const add = (rows, wt) => {
    if (!rows?.length) return;
    const teams = {};
    for (const r of rows) {
      const s = r.stats; if (!r.team || !s) continue;
      const T = (teams[r.team] ||= { tgt: 0, car: 0, rzT: 0, rzC: 0 });
      T.tgt += num(s.rec_tgt); T.rzT += num(s.rec_rz_tgt);
      if (r.player?.position !== 'QB') { T.car += num(s.rush_att); T.rzC += num(s.rush_rz_att); }
    }
    for (const r of rows) {
      const s = r.stats; if (!r.team || !s || !(num(s.off_snp) > 0 || num(s.gp) > 0) || r.player?.position === 'QB') continue;
      const T = teams[r.team], key = `${r.player_id}|${r.team}`;
      let a = acc.get(key); if (!a) acc.set(key, (a = { n: 0, tgt: 0, T: 0, car: 0, C: 0, rzT: 0, RT: 0, rzC: 0, RC: 0 }));
      a.n += wt; a.tgt += wt * num(s.rec_tgt); a.T += wt * T.tgt; a.car += wt * num(s.rush_att); a.C += wt * T.car;
      a.rzT += wt * num(s.rec_rz_tgt); a.RT += wt * T.rzT; a.rzC += wt * num(s.rush_rz_att); a.RC += wt * T.rzC;
    }
  };
  cur.forEach((rows, i) => add(rows, DECAY ** (through - 1 - i)));
  prev.forEach((rows, i) => add(rows, DECAY ** (through + GAP + (prev.length - 1 - i))));
  const out = new Map();
  for (const [key, a] of acc) {
    const tgt = a.T ? a.tgt / a.T : 0, car = a.C ? a.car / a.C : 0;
    // red-zone looks are few, so they start from the player's overall share
    out.set(key, { n: a.n, tgt, car, rzT: (a.rzT + RZ_PRIOR * tgt) / (a.RT + RZ_PRIOR), rzC: (a.rzC + RZ_PRIOR * car) / (a.RC + RZ_PRIOR) });
  }
  return out;
}

/**
 * rows: the week's engine rows ({ pid, pos, team, s: projected stats }). Returns new rows whose
 * targets, catches, yards, carries and touchdowns follow historic equity. Team totals, each
 * player's catch rate and yards per catch or carry, and everything about quarterbacks stay as projected.
 * weight: 1 = history as described above, 0 = projections untouched.
 */
export function applyEquity(rows, eq, { weight = 1 } = {}) {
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
