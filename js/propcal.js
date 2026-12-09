// Player prop lines as the main calibration target. Where a sportsbook has posted a line for a
// player (passing, rushing and receiving yards, attempts, completions, receptions), his expected
// numbers move PROP_W of the way from the projection-and-history blend toward what the line says.
// A player with no line posted keeps the blend.
//
// A prop line is close to a median, and the simulation is fed averages, so each line is first turned
// into the average that players with that line really went on to post. FIT[market] = [a, b] means
// average = a + b x line, fitted on 9,469 closing lines and the real results that followed, weeks 1-13
// of 2026 (tools/evals.mjs --dumpprops; ESPN keeps no prop lines for earlier seasons).
// Yardage averages sit above the line because a few big games
// pull the average up; attempts and completions sit about on it.
//
// PROP_W was swept on the 2,416 real player-games of 2026 (players Sleeper projected for 5+ points,
// history shares at 50%, six seeds for 60-90% and three for the rest). Average miss of the simulated
// average against the real score, in fantasy points (Sleeper's own projection: 5.568):
//   0%: 5.523   50%: 5.494   60%: 5.488   75%: 5.467   80%: 5.473   90%: 5.475   100%: 5.491
// 75% was best on every seed, but 75-90% are within 0.008 of each other. By position the range score
// (lower is better) goes from 1.838 to 1.805 for running backs and 1.676 to 1.659 for tight ends;
// receivers (1.874 to 1.875) and quarterbacks (2.100 to 2.089) barely move. The backtest uses closing
// lines, the sharpest there are; the live site uses whatever is posted when it runs, and nothing at
// all early in the week before lines go up.
export const PROP_W = 0.75;
const FIT = {
  pass_yd: [13.7, 0.952], pass_att: [-2.46, 1.063], pass_cmp: [0.32, 0.970], pass_rush_yd: [22.9, 0.905],
  rush_yd: [2.12, 1.023], rush_att: [-0.77, 1.073], rec_yd: [5.20, 0.977], rec: [0.35, 0.900], rush_rec_yd: [3.13, 1.000],
};
// the same fit by position, where a position has enough lines of its own (at least 170)
const FIT_POS = {
  rec_yd: { RB: [5.46, 0.899], WR: [7.73, 0.958], TE: [4.64, 0.893] }, rec: { RB: [0.68, 0.779], WR: [0.23, 0.952], TE: [0.43, 0.820] },
  rush_yd: { RB: [3.58, 1.007], QB: [3.72, 0.805] }, rush_att: { RB: [-0.76, 1.074], QB: [0.35, 0.822] }, rush_rec_yd: { RB: [2.79, 1.004] },
};
// touchdowns follow a line's pull on yards or volume only halfway: a line says little about scoring
const TD_POW = 0.5;
export const PROP_MARKETS = Object.keys(FIT);
export const meanOfLine = (market, line, pos = null) => { const c = FIT_POS[market]?.[pos] || FIT[market]; return c && Number.isFinite(line) ? Math.max(0, c[0] + c[1] * line) : null; };
const num = (v) => (Number.isFinite(v) ? v : 0);

/** props: [{ espn, market, line }], espnToPid: Map. -> Map pid -> { market: line } */
export function linesByPlayer(props, espnToPid) {
  const out = new Map();
  for (const pr of props || []) { const pid = espnToPid.get(pr.espn); if (!pid || !FIT[pr.market]) continue; (out.get(pid) || out.set(pid, {}).get(pid))[pr.market] = pr.line; }
  return out;
}

/**
 * rows: the week's engine rows ({ pid, pos, team, s }). lines: Map pid -> { market: line }.
 * Returns new rows. Yardage moves toward its own line; volume (attempts, catches, targets) moves toward
 * its own line when there is one and with the yardage otherwise; touchdowns follow the volume. A
 * combined line (rush + receiving yards) fills in whichever half has no line of its own.
 */
export function applyProps(rows, lines, { weight = PROP_W, skip = null } = {}) {
  if (!lines?.size || !(weight > 0)) return rows;
  return rows.map((r) => {
    const L = lines.get(r.pid); if (!L || skip?.has(r.pid)) return r;
    const s = { ...r.s }, T = (m) => (L[m] != null ? meanOfLine(m, L[m], r.pos) : null);
    // factor that moves `cur` the chosen share of the way to `target`
    const f = (cur, target) => (target == null || !(cur > 0) ? null : Math.min(2.5, Math.max(0.35, ((1 - weight) * cur + weight * target) / cur)));
    let used = 0; const use = (x) => { if (x != null) used++; return x; };
    // targets for each half, a combined line filling in the half without its own
    let passY = T('pass_yd'), rushY = T('rush_yd'), recY = T('rec_yd');
    const pr = T('pass_rush_yd'), rr = T('rush_rec_yd');
    if (pr != null) { if (passY != null && rushY == null) rushY = Math.max(0, pr - passY); else if (rushY != null && passY == null) passY = Math.max(0, pr - rushY); }
    if (rr != null) { if (rushY != null && recY == null) recY = Math.max(0, rr - rushY); else if (recY != null && rushY == null) rushY = Math.max(0, rr - recY); }
    const both = (a, b, tot) => (tot != null ? f(num(s[a]) + num(s[b]), tot) : null);
    if (r.pos === 'QB') {
      const fy = use(f(num(s.pass_yd), passY)) ?? (passY == null && rushY == null ? use(both('pass_yd', 'rush_yd', pr)) : null);
      const fa = use(f(num(s.pass_att), T('pass_att'))), fc = use(f(num(s.pass_cmp), T('pass_cmp')));
      const vol = fa ?? fc ?? (fy != null ? Math.sqrt(fy) : null);
      if (fy != null) { s.pass_yd = num(s.pass_yd) * fy; s.pass_td = num(s.pass_td) * fy ** TD_POW; }
      if (vol != null) { s.pass_att = num(s.pass_att) * vol; s.pass_int = num(s.pass_int) * vol; s.pass_sack = num(s.pass_sack) * vol; }
      if ((fc ?? vol) != null) s.pass_cmp = num(s.pass_cmp) * (fc ?? vol);
    }
    const comboRR = rushY == null && recY == null ? use(both('rush_yd', 'rec_yd', rr)) : null;
    const fry = use(f(num(s.rush_yd), rushY)) ?? comboRR, fra = use(f(num(s.rush_att), T('rush_att')));
    if ((fry ?? fra) != null) { s.rush_yd = num(s.rush_yd) * (fry ?? fra); const v = fra ?? fry; s.rush_att = num(s.rush_att) * v; s.rush_td = num(s.rush_td) * v ** TD_POW; }
    const fyd = use(f(num(s.rec_yd), recY)) ?? comboRR, frc = use(f(num(s.rec), T('rec')));
    if ((fyd ?? frc) != null) { const v = frc ?? fyd; s.rec = num(s.rec) * v; s.rec_tgt = num(s.rec_tgt) * v; s.rec_yd = num(s.rec_yd) * (fyd ?? frc); s.rec_td = num(s.rec_td) * (fyd ?? frc) ** TD_POW; }
    return used ? { ...r, s, props: used } : r;
  });
}
