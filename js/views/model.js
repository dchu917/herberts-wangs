// "Model" section. Title odds, playoff paths, roster dependency, weekly projections and the
// lineup lab are counted from simulated worlds: whole versions of the rest of the season, each
// built from one play-by-play simulation of every remaining week (see js/worlds.js and js/sim.js).
// Injury history and the trade market are a saved snapshot of the Antigravity analytics pipeline
// (data/model/*.json, copied by tools/sync_model.sh). All tab/toggle state lives in the hash:
// #/model/<tab>/<a>/<b>.
import { esc, fmt, fmt1, pct, signed, mean, teamChip, playerCell, posBadge, sortableTable, scorePoints } from '../util.js';
import { barList, lineChart, seqColor, seqText, divColor, probBar } from '../charts.js';
import { CONFIG } from '../config.js';
import { api } from '../api.js';
import { weekGames } from '../analytics.js';
import { worldStats, weekMatrix, injuryCost, dependency, leverage, lineupOptions, beatMedian, beats, describeWorld, roundName, carryOver, worldInjuries } from '../worlds.js';
import { CARRY, AVAIL } from '../volatility.js';
import { HEAVY_X } from '../weeksim.js';

const cache = new Map();
const load = (name) => {
  if (!cache.has(name)) {
    cache.set(name, fetch(`data/model/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`Model data "${name}" is missing. Run tools/sync_model.sh.`);
      return r.json();
    }).catch((e) => { cache.delete(name); throw e; }));
  }
  return cache.get(name);
};

const TABS = [
  ['odds', 'Title odds'], ['paths', 'Playoff paths'], ['dependency', 'Roster dependency'], ['projections', 'Weekly projections'], ['lineup', 'Lineup lab'],
  ['injuries', 'Injury history'], ['market', 'Trade market'],
];
const SNAPSHOT = new Set(['injuries', 'market']);

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const p1 = (v, d = 1) => (v == null ? '–' : `${Number(v).toFixed(d)}%`);
// odds given as a share (0–1)
const pp = (v, d = 1) => (v == null ? '–' : v >= 0.99995 ? '100%' : `${(v * 100).toFixed(d)}%`);
const dPct = (v, d = 2) => (v == null ? '–' : `<span class="${v > 0.004 ? 'pos-t' : v < -0.004 ? 'neg-t' : 'muted'}">${signed(v, d)}</span>`);
const dNum = (v, d = 1) => (v == null ? '–' : `<span class="${v > 0 ? 'pos-t' : v < 0 ? 'neg-t' : 'muted'}">${signed(v, d)}</span>`);
const seg = (items, active, href) => `<div class="seg">${items.map(([k, l]) => `<a href="${href(k)}" class="${String(k) === String(active) ? 'active' : ''}">${l}</a>`).join('')}</div>`;
const section = (title, sub, body) => `<div class="card"><div class="card-head"><h2>${title}</h2>${sub ? `<span class="muted">${sub}</span>` : ''}</div>${body}</div>`;
const tile = (k, v, s = '') => `<div class="tile"><div class="tile-k">${k}</div><div class="tile-v">${v}</div>${s ? `<div class="tile-s">${s}</div>` : ''}</div>`;
const plainTable = (head, rows, cls = '') => `<div class="table-wrap"><table class="data ${cls}"><thead><tr>${head.map((h) => (Array.isArray(h) ? `<th class="${h[1]}"${h[2] ? ` title="${esc(h[2])}"` : ''}>${h[0]}</th>` : `<th>${h}</th>`)).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const NOISE = 'Odds are counted from a few thousand simulated versions of each week, so differences of a point or two are within simulation noise.';

/** Helpers bound to the current season. mc (the snapshot) is only passed for the snapshot tabs. */
function kit(ctx, mc) {
  const S = ctx.S, live = String(S?.season) === '2026';
  const base = mc?.injury_regimes?.['1x'] || [];
  const dnToRid = new Map(base.map((r) => [r.display_name, r.roster_id]));
  const ridToDn = new Map(base.map((r) => [r.roster_id, r.display_name]));
  const mine = S?.teams.find((t) => t.ownerId === CONFIG.trackUserId || (t.coOwners || []).includes(CONFIG.trackUserId));
  const meRid = mc ? dnToRid.get(CONFIG.trackUsername) ?? null : mine?.rid ?? null;
  const chip = (rid, dn, sub) => {
    const t = (!mc || live) && rid != null ? ctx.team(rid) : null;
    if (t) return teamChip(t, { size: 20, sub: sub != null ? esc(sub) : dn ? esc(dn) : '' });
    const name = dn ?? ridToDn.get(Number(rid)) ?? `Team ${rid}`;
    return `<span class="chip"><span class="chip-text"><span class="chip-name">${esc(name)}</span>${sub ? `<span class="chip-sub">${esc(sub)}</span>` : ''}</span></span>`;
  };
  const name = (rid) => ctx.team(rid)?.name ?? ridToDn.get(Number(rid)) ?? `Team ${rid}`;
  const short = (rid) => { const n = name(rid); return n.length > 10 ? `${n.slice(0, 9)}…` : n; };
  const chipDn = (dn, sub) => chip(dnToRid.get(dn) ?? null, dn, sub);
  const pl = (pid, nm, pos, sub) => {
    const p = pid != null && ctx.players ? ctx.players[pid] : null;
    if (p) return playerCell(p, sub ? { sub } : {});
    return `<span class="m-pl"><b>${esc(nm)}</b> ${pos ? posBadge(pos) : ''}${sub ? ` <span class="muted small">${esc(sub)}</span>` : ''}</span>`;
  };
  const pname = (pid) => ctx.players?.[pid]?.name || String(pid);
  const isMe = (rid) => meRid != null && Number(rid) === Number(meRid);
  const meAttr = (rid) => (isMe(rid) ? 'class="me"' : '');
  return { live, base, dnToRid, ridToDn, meRid, mine, chip, chipDn, name, short, pl, pname, isMe, meAttr };
}

/** Scatter with independent x/y scales (the shared chart helper uses one scale for both). */
function xyScatter({ points, xLabel, yLabel, xFmt = (v) => v, yFmt = (v) => v, labelTop = 4 }) {
  const W = 720, H = 320, m = { l: 46, r: 18, t: 14, b: 40 };
  const ext = (a) => { let lo = Math.min(...a), hi = Math.max(...a); const pad = (hi - lo) * 0.06 || 1; return [lo - pad, hi + pad]; };
  const [x0, x1] = ext(points.map((p) => p.x)), [y0, y1] = ext(points.map((p) => p.y));
  const X = (v) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const ticks = (lo, hi, n) => { const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0)); const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= step0); const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(+v.toFixed(6)); return out; };
  const gy = ticks(y0, y1, 5).map((t) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${yFmt(t)}</text>`).join('');
  const gx = ticks(x0, x1, 6).map((t) => `<text class="axis" x="${X(t)}" y="${H - 22}" text-anchor="middle">${xFmt(t)}</text>`).join('');
  const top = new Set([...points].sort((a, b) => (b.rank ?? b.y) - (a.rank ?? a.y)).slice(0, labelTop).map((p) => p.label));
  const marks = points.map((p) => `<g data-tip="${esc(p.tip)}"><circle cx="${X(p.x)}" cy="${Y(p.y)}" r="11" fill="transparent"/><circle cx="${X(p.x)}" cy="${Y(p.y)}" r="4.5" fill="${p.color || 'var(--s1)'}" stroke="var(--bg)" stroke-width="2"/>${top.has(p.label) ? `<text class="pt-label" x="${X(p.x) + (X(p.x) > W * 0.7 ? -8 : 8)}" y="${Y(p.y) - 7}" text-anchor="${X(p.x) > W * 0.7 ? 'end' : 'start'}">${esc(p.label)}</text>` : ''}</g>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${gy}${gx}<text class="axis" x="${(W + m.l) / 2}" y="${H - 4}" text-anchor="middle">${esc(xLabel)}</text><text class="axis" transform="translate(12 ${(H - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(yLabel)}</text>${marks}</svg>`;
}

/* ---------------------------------------------------------------- worlds */
/** The season simulation plus each remaining week's play-by-play results it was built from. */
async function worldCtx(ctx) {
  const S = ctx.S, sim = await ctx.sim(S), wsBy = {};
  await Promise.all(sim.weeks.map(async (w) => { const ws = await ctx.weekSim(w, { S }); if (ws && !ws.empty) wsBy[w] = ws; }));
  sim._stats ||= worldStats(sim);
  const weeks = sim.weeks.filter((w) => wsBy[w]);
  const playoffWeeks = sim.rounds.flatMap((r) => r.weeks).filter((w) => weeks.includes(w));
  const roundOf = (w) => sim.rounds.find((r) => r.weeks.includes(w));
  const weekLabel = (w) => { const r = roundOf(w); return r ? `Week ${w} · ${roundName(sim, r.r)}` : `Week ${w}`; };
  return { S, sim, wsBy, stats: sim._stats, weeks, playoffWeeks, roundOf, weekLabel };
}
const sortedCopy = (a) => Float32Array.from(a).sort();
const qOf = (s, p) => s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];

/* ------------------------------------------------------------------ odds */
async function tabOdds(ctx, K, regime = 'base') {
  const REG = {
    base: ['Base', {}, 'This week\'s injury report and normal injury rates · fantasy teams linked through the NFL games they share'],
    healthy: ['No injuries', { variant: 'healthy' }, 'Everyone with a projection plays every snap of every week'],
    heavy: ['Heavy injuries', { variant: 'heavy' }, `Injury rates ${HEAVY_X}× normal`],
    uncorr: ['Uncorrelated', { mode: 'uncorrelated' }, 'Each fantasy team draws its own version of every week, so shared NFL games no longer link them'],
    naive: ['Bell curve', { mode: 'naive' }, 'Plain bell-curve scores from each team\'s average and spread'],
  };
  if (!REG[regime]) regime = 'base';
  const B = await worldCtx(ctx), { S } = B;
  const sim = regime === 'base' ? B.sim : await ctx.sim(S, REG[regime][1]);
  const st = (sim._stats ||= worldStats(sim));
  const w0 = sim.weeks[0], N = S.teams.length, P = sim.P;
  const costs = B.weeks.map((w) => injuryCost(B.wsBy[w]));
  const rows = S.teams.map((t) => {
    const s = st.byRid[t.rid], b = B.stats.byRid[t.rid], d = sim.dists[w0]?.[t.rid] || {}, c = costs.map((x) => x[t.rid]).filter((v) => v != null);
    return { t, ...s, dChamp: (s.champ - b.champ) * 100, dPo: (s.playoff - b.playoff) * 100, wkMean: d.mean, wkSd: d.sd, wkScore: d.score, injCost: c.length ? mean(c) : null };
  });
  const me = rows.find((r) => K.isMe(r.rid)), fav = [...rows].sort((a, b) => b.champ - a.champ)[0];
  const meP90 = me?.wkScore?.length ? qOf(sortedCopy(me.wkScore), 0.9) : null;
  const tiles = `<div class="tiles">
    ${me ? tile(`${esc(me.t.name)} · playoffs`, pp(me.playoff), `${me.t.wins}–${me.t.losses} · ${fmt1(me.wins)} expected wins`) : ''}
    ${me ? tile(`${esc(me.t.name)} · title`, pp(me.champ), me.champIfIn != null && me.playoff < 0.9995 ? `${pp(me.champIfIn)} if they make the playoffs` : `${pp(me.final)} to reach the final`) : ''}
    ${me && me.wkMean != null ? tile(`Week ${w0} projection`, `${fmt1(me.wkMean)} <span class="muted small">± ${fmt1(me.wkSd)}</span>`, meP90 != null ? `Top-10% week: ${fmt1(meP90)}` : '') : ''}
    ${tile('Title favorite', K.chip(fav.rid), `${pp(fav.champ)} to win it all`)}
  </div>`;

  const cols = [
    { key: 'team', label: 'Team', sort: (r) => r.t.name.toLowerCase(), render: (r) => K.chip(r.rid) },
    { key: 'rec', label: 'Record', num: true, sort: (r) => r.t.wins, render: (r) => `${r.t.wins}–${r.t.losses}` },
    { key: 'wins', label: 'Exp. wins', num: true, title: 'Expected final wins, with the 10th–90th percentile range across worlds', render: (r) => `${fmt1(r.wins)} <span class="muted small">[${fmt(r.winsP10, 0)}–${fmt(r.winsP90, 0)}]</span>` },
    { key: 'playoff', label: 'Playoffs', num: true, cls: 'prob', render: (r) => `${probBar(r.playoff)} ${pp(r.playoff)}` },
    ...(sim.byes ? [{ key: 'bye', label: 'Bye', num: true, render: (r) => pp(r.bye) }] : []),
    { key: 'semi', label: 'Semis', num: true, render: (r) => pp(r.semi) },
    { key: 'final', label: 'Final', num: true, render: (r) => pp(r.final) },
    { key: 'champ', label: 'Title', num: true, cls: 'prob', render: (r) => `${probBar(r.champ, 'var(--s4)')} <b>${pp(r.champ)}</b>` },
    ...(regime !== 'base' ? [{ key: 'dChamp', label: 'vs Base', num: true, title: 'Title odds here minus title odds in the Base worlds, in percentage points', render: (r) => dPct(r.dChamp, 1) }] : []),
    { key: 'champIfIn', label: 'Title if in', num: true, title: 'Title odds in the worlds where the team makes the playoffs', sort: (r) => r.champIfIn ?? -1, render: (r) => (r.playoff > 0 && r.champIfIn != null ? pp(r.champIfIn) : '–') },
    { key: 'wkMean', label: `Wk ${w0} proj`, num: true, render: (r) => (r.wkMean == null ? '–' : `${fmt1(r.wkMean)} <span class="muted small">± ${fmt1(r.wkSd)}</span>`) },
    ...(regime === 'base' ? [{ key: 'injCost', label: 'Inj. pts lost / wk', num: true, title: 'Average score in simulations where no starter sat or left early, minus the overall average, per remaining week', sort: (r) => r.injCost ?? -1, render: (r) => (r.injCost == null ? '–' : fmt1(Math.max(0, r.injCost))) }] : []),
  ];
  const table = sortableTable(cols, rows, { initial: { key: 'champ', dir: -1 }, rowAttr: (r) => K.meAttr(r.rid) });

  const avgSeed = (r) => r.seedProbs.reduce((s, v, i) => s + v * (i + 1), 0);
  const seedHeat = `<div class="table-wrap"><table class="data heat"><thead><tr><th>Team</th>${Array.from({ length: N }, (_, k) => `<th class="num ${k === P - 1 ? 'cut' : ''}">${k + 1}</th>`).join('')}</tr></thead><tbody>${[...rows].sort((a, b) => avgSeed(a) - avgSeed(b)).map((r) => `<tr ${K.meAttr(r.rid)}><td>${K.chip(r.rid)}</td>${r.seedProbs.map((v, k) => `<td class="hc ${k === P - 1 ? 'cut' : ''}" style="background:${seqColor(v)};color:${seqText(v)}" data-tip="${esc(`${esc(r.t.name)} finish as the ${k + 1} seed in ${pp(v)} of worlds`)}">${v >= 0.995 ? '100' : v >= 0.005 ? Math.round(v * 100) : v > 0 ? '<1' : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  const lede = `<p class="muted small foot">${regime === 'base' ? '' : `"vs Base" compares these worlds with the Base worlds. `}${NOISE}</p>`;
  let extra = '', mountWorld = null;
  if (regime === 'base') {
    // ---- bench depth: what one lost starter costs, from the first playoff week still to be played
    const wD = B.playoffWeeks[0] ?? B.weeks[0], wsD = B.wsBy[wD];
    if (wsD) {
      const cost = injuryCost(wsD);
      const depth = wsD.teams.map((x) => {
        const tools = wsD.lineupTools(x.rid), inL = new Set(x.lineup);
        const bench = (tools?.pool || []).filter((p) => !inL.has(p.pid)).sort((a, b) => b.proj - a.proj)[0];
        const drop = Object.fromEntries(['QB', 'RB', 'WR', 'TE'].map((pos) => {
          const top = x.inj.risks.filter((r) => ctx.players[r.pid]?.pos === pos).sort((a, b) => b.proj - a.proj)[0];
          return [pos, top ? { pid: top.pid, proj: top.proj, sub: top.sub, d: (top.sub?.pts ?? 0) - top.proj } : null];
        }));
        return { rid: x.rid, champ: B.stats.byRid[x.rid].champ, cost: cost[x.rid], anySit: x.inj.anySit, drop, bench };
      }).sort((a, b) => b.champ - a.champ);
      const cell = (d) => (d ? `<td class="num" data-tip="${esc(`<div class="tip-title">${esc(K.pname(d.pid))} out</div>Projected ${fmt1(d.proj)}. ${d.sub ? `${esc(K.pname(d.sub.pid))} steps in at ${fmt1(d.sub.pts)}.` : 'No one on the bench fits the slot.'}`)}"><span class="${d.d <= -10 ? 'neg-t' : ''}">${signed(d.d)}</span></td>` : '<td class="num muted">–</td>');
      extra += section('Bench depth', `Week ${wD} · projected points lost if the top starter at a position is ruled out and the best bench player steps in`, `${plainTable(
        ['Team', ['Title', 'num'], ['A starter sits', 'num', 'Chance at least one starter is inactive that week'], ['Inj. pts lost', 'num', 'Average score when no starter sat or left early, minus the overall average'], ['QB1 out', 'num'], ['RB1 out', 'num'], ['WR1 out', 'num'], ['TE1 out', 'num'], 'Best bench player'],
        depth.map((d) => `<tr ${K.meAttr(d.rid)}><td>${K.chip(d.rid)}</td><td class="num"><b>${pp(d.champ)}</b></td><td class="num">${pp(d.anySit, 0)}</td><td class="num">${d.cost == null ? '–' : fmt1(Math.max(0, d.cost))}</td>${['QB', 'RB', 'WR', 'TE'].map((p) => cell(d.drop[p])).join('')}<td class="small">${d.bench ? `${esc(K.pname(d.bench.pid))} <span class="muted">${fmt1(d.bench.proj)}</span>` : '<span class="muted">–</span>'}</td></tr>`),
      )}<p class="muted small foot">Hover a drop to see who is lost and who steps in. To see what injuries do to the odds themselves, switch the table above to "No injuries" or "Heavy injuries": each replays every remaining week at that injury level.</p>`);
    }
    // ---- the worlds themselves
    const finals = B.stats.finals.slice(0, 8);
    const finalsTable = finals.length ? plainTable(['Final', ['Happens in', 'num'], 'Who wins it'],
      finals.map((f) => `<tr><td><span class="m-vs">${K.chip(f.a)}<span class="muted">vs</span>${K.chip(f.b)}</span></td><td class="num"><b>${pp(f.p)}</b></td><td class="prob">${probBar(f.aWin)} ${esc(K.short(f.a))} ${pp(f.aWin, 0)} · ${esc(K.short(f.b))} ${pp(1 - f.aWin, 0)}</td></tr>`)) : '';
    const champs = rows.filter((r) => r.champ > 0).sort((a, b) => b.champ - a.champ);
    // ---- week-to-week dependence: counted back out of the worlds and set beside the real rates
    const pairsW = B.weeks.slice(1).map((w) => [B.wsBy[w - 1], B.wsBy[w]]).filter(([x, y]) => x && y && y.chainOf && y.chainOf === x.runId);
    if (pairsW.length) {
      const acc = {};
      for (const [x, y] of pairsW) { const c = carryOver(x, y, (pid) => ctx.players[pid]?.pos); if (!c) continue; for (const [k, st] of Object.entries(c)) { const a = (acc[k] ||= [0, 1, 2].map(() => ({ n: 0, sit: 0, exit: 0, pl: 0 }))); st.forEach((v, j) => { a[j].n += v.n; a[j].sit += (v.sit || 0) * v.n; a[j].pl += v.n * (1 - (v.sit || 0)); a[j].exit += (v.exit || 0) * v.n * (1 - (v.sit || 0)); }); } }
      const real = (pos, j) => (j === 0 ? CARRY[pos].normal : j === 1 ? AVAIL[pos].stay : CARRY[pos].limited);
      const POSN = ['QB', 'RB', 'WR', 'TE'].filter((p) => acc[p]);
      const rowsC = [['A normal game', 0], ['Left a game early', 2], ['Sat out', 1]].map(([label, j]) => `<tr><td>${label}</td>${POSN.map((p) => { const a = acc[p][j]; return `<td class="num"><b>${a.n ? pp(a.sit / a.n, 0) : '–'}</b> <span class="muted small">real ${pp(real(p, j), 0)}</span></td>`; }).join('')}<td class="num">${acc.ALL[j].pl ? pp(acc.ALL[j].exit / acc.ALL[j].pl, 0) : '–'}</td><td class="num muted">${fmt(acc.ALL[j].n / pairsW.length, j ? 1 : 0)}</td></tr>`);
      extra += section('How one week leads to the next', `Weeks ${B.weeks[0]}–${B.weeks[B.weeks.length - 1]} are played in order inside each world`, `
        <p class="muted small">World 1 is simulation 1 of every week, and each week starts from where that world's previous week ended. A player who is hurt or sits in one week is more likely to sit the next, his backup inherits the work, and a fantasy team that lost a starter in Week ${B.weeks[0]} is still short in the bracket. Seeds come from that world's Week ${sim.regWeeks[0] ?? B.weeks[0]} results, and each playoff round is played by whoever won the round before.</p>
        ${plainTable(['The week before, he had…', ...POSN.map((p) => [`${p} sits the next week`, 'num', 'In the worlds, with the real 2023–2026 rate beside it']), ['Leaves early if he plays', 'num'], ['Players per world-week', 'num', 'Average number of players projected for 5+ points in that situation']], rowsC)}
        <p class="muted small foot">Bold is counted from the worlds; "real" is what happened to NFL regulars over 2023–2026 (a game at under half of a player's usual snaps stands in for leaving early). "Sat out" runs above the real rate because players already on injured reserve stay out 85% of the time. Scoring form is not carried over: in the same real games a 10-point surprise was worth about 0.4 points the next week.</p>`);
    }
    extra += section('Inside the worlds', `${sim.trials.toLocaleString()} complete versions of the rest of the season`, `
      <h3 class="m-sub">Most common finals</h3>${finalsTable}
      <h3 class="m-sub">Open one world</h3>
      <div class="filters m-worldbar"><label class="muted small">Show a world where <select id="m-world-f"><option value="">anything happens</option>${champs.map((r) => `<option value="${r.rid}">${esc(r.t.name)} win the title (${pp(r.champ, 0)})</option>`).join('')}</select></label><button class="btn" id="m-world-next" type="button">Show another world</button></div>
      <div id="m-world"></div>`);
    const games = Object.fromEntries(sim.regWeeks.map((w) => [w, weekGames(S, w).map((g) => [g.a.roster_id, g.b.roster_id])]));
    const actual = (w, rid) => (S.matchups[w] || []).find((x) => x.roster_id === rid)?.points || 0;
    const W = sim.worlds, idx = new Map(sim.teams.map((r, i) => [r, i]));
    const pick = (rid) => {
      const n = W.n; let t = Math.floor(Math.random() * n);
      if (rid != null) { const i = idx.get(Number(rid)); for (let k = 0; k < n; k++) { const u = (t + k) % n; if (W.elim[u * W.N + i] === 9) { t = u; break; } } }
      return t;
    };
    const who = (rid, sd) => `<span class="m-wt nm">${sd ? `<span class="seed ${sd <= P ? 'in' : ''}">${sd}</span>` : ''}<span class="nm">${esc(K.name(rid))}</span></span>`;
    const renderWorld = (t) => {
      const d = describeWorld(sim, t, games, actual), seedOf = new Map(d.seeds.map((s) => [s.rid, s.seed]));
      const reg = d.reg.map((wk) => `<div><h4>Week ${wk.w}${S.medianGame ? ` <span class="muted">· league median ${fmt1(wk.median)}</span>` : ''}</h4>${wk.games.map((g) => { const aw = g.sa >= g.sb; return `<div class="m-wg m-game"><span class="l ${aw ? 'w' : ''}"><span class="nm">${esc(K.name(g.a))}</span><b>${fmt1(g.sa)}</b></span><span class="muted">–</span><span class="r ${aw ? '' : 'w'}"><b>${fmt1(g.sb)}</b><span class="nm">${esc(K.name(g.b))}</span></span></div>`; }).join('')}</div>`).join('');
      const seeds = `<div><h4>Final seeds</h4>${d.seeds.map((s) => `<div class="m-wg">${who(s.rid, s.seed)}<span class="muted">${fmt(s.wins, s.wins % 1 ? 1 : 0)} wins</span></div>`).join('')}</div>`;
      const br = d.bracket.map((r) => `<div><h4>${roundName(sim, r.r)} <span class="muted">· Week ${r.weeks.join('–')}</span></h4>${r.matches.map((m) => { const aw = m.winner === m.a; return `<div class="m-wg m-game"><span class="l ${aw ? 'w' : ''}">${who(m.a, m.seedA)}<b>${fmt1(m.sa)}</b></span><span class="muted">–</span><span class="r ${aw ? '' : 'w'}"><b>${fmt1(m.sb)}</b>${who(m.b, m.seedB)}</span></div>`; }).join('') || '<p class="muted small">No games.</p>'}</div>`).join('');
      const FL = { 1: 'sat out', 2: 'left early' };
      const inj = worldInjuries(sim, B.wsBy, t).map((x) => `<div><h4>Week ${x.w} <span class="muted">· starters lost</span></h4>${x.list.length ? x.list.map((p) => `<div class="m-wg"><span class="m-wt nm"><span class="nm">${esc(K.pname(p.pid))}</span></span><span class="muted">${esc(K.short(p.rid))} · ${FL[p.f]}${p.was ? ` <span class="tag">${p.was === 1 ? 'out last week too' : 'hurt last week'}</span>` : ''}</span></div>`).join('') : '<div class="muted small">None</div>'}</div>`).join('');
      return `<div class="m-world-head">World ${(t + 1).toLocaleString()} of ${W.n.toLocaleString()}${d.champion != null ? ` · champion: <b>${esc(K.name(d.champion))}</b>` : ''}</div><div class="m-world-grid">${reg}${seeds}${br}</div>${inj ? `<h3 class="m-sub">Injuries in this world</h3><div class="m-world-grid">${inj}</div>` : ''}`;
    };
    mountWorld = () => {
      const box = document.getElementById('m-world'), f = document.getElementById('m-world-f'), b = document.getElementById('m-world-next');
      if (!box) return;
      const go = () => { box.innerHTML = renderWorld(pick(f.value === '' ? null : f.value)); };
      b.addEventListener('click', go); f.addEventListener('change', go); go();
    };
  }

  return {
    html: `${tiles}
    ${section('Playoff and title odds', `${REG[regime][2]} · ${sim.trials.toLocaleString()} worlds`, `<div class="filters">${seg(Object.entries(REG).map(([k, v]) => [k, v[0]]), regime, (k) => `#/model/odds/${k}`)}</div>${table.html}${lede}`)}
    ${section('Seed distribution', 'Percent chance of each final seed · line marks the playoff cut', seedHeat)}
    ${extra}`,
    mount: () => { table.mount(); mountWorld?.(); },
  };
}

/* ----------------------------------------------------------------- paths */
async function tabPaths(ctx, K, ridArg, wkArg) {
  const B = await worldCtx(ctx), { sim, stats } = B;
  if (!B.playoffWeeks.length) return section('Playoff paths', '', '<p class="muted">No playoff weeks are left to simulate.</p>');
  const wk = B.playoffWeeks.includes(Number(wkArg)) ? Number(wkArg) : B.playoffWeeks[0];
  let cont = ctx.S.teams.filter((t) => stats.byRid[t.rid].playoff >= 0.005).sort((a, b) => stats.byRid[b.rid].champ - stats.byRid[a.rid].champ || stats.byRid[b.rid].playoff - stats.byRid[a.rid].playoff);
  if (!cont.length) cont = [...ctx.S.teams];
  const selRid = cont.some((c) => String(c.rid) === String(ridArg)) ? Number(ridArg) : (cont.some((c) => K.isMe(c.rid)) ? K.meRid : cont[0].rid);
  const ws = B.wsBy[wk], h2h = (ws._h2h ||= weekMatrix(ws));
  const href = (r, w) => `#/model/paths/${r}/${w}`;

  const matrix = `<div class="table-wrap"><table class="data heat h2h"><thead><tr><th>Row beats column</th>${cont.map((c) => `<th class="num" title="${esc(c.name)}">${esc(K.short(c.rid))}</th>`).join('')}<th class="num">Proj</th><th class="num">± SD</th><th class="num">10th–90th</th></tr></thead><tbody>${cont.map((a) => {
    const x = ws.byRid.get(a.rid) || {};
    return `<tr ${K.meAttr(a.rid)}><td>${K.chip(a.rid)}</td>${cont.map((b) => {
      if (a.rid === b.rid) return '<td class="hc self"></td>';
      const v = h2h[a.rid]?.[b.rid];
      if (v == null) return '<td class="hc muted">–</td>';
      return `<td class="hc" style="background:${divColor(Math.max(-1, Math.min(1, (v * 100 - 50) / 22)))};color:#eef3fb" data-tip="${esc(`${esc(a.name)} outscore ${esc(b.name)} in ${pp(v)} of Week ${wk} simulations`)}">${Math.round(v * 100)}</td>`;
    }).join('')}<td class="num"><b>${fmt1(x.mean)}</b></td><td class="num muted">${fmt1(x.sd)}</td><td class="num muted">${fmt(x.p10, 0)}–${fmt(x.p90, 0)}</td></tr>`;
  }).join('')}</tbody></table></div>`;

  const C = stats.byRid[selRid], R = sim.rounds;
  const oppTxt = (o) => (o.length ? o.map((z) => `${esc(K.name(z.rid))} <span class="muted">${pp(z.share, 0)}</span>`).join(' · ') : '<span class="muted">–</span>');
  const seeds = C.bySeed.length ? plainTable(
    [['Seed', 'num'], ['Chance of this seed', 'num'], ...R.map(({ r }) => [`Win ${roundName(sim, r).toLowerCase()}`, 'num', 'Win rate in the worlds where the team plays this round from this seed']), ['Reach final', 'num'], ['Title from this seed', 'num'], ...R.map(({ r }) => `Likely ${roundName(sim, r).toLowerCase()} opponent`)],
    C.bySeed.map((s) => `<tr><td class="num"><span class="seed in">${s.seed}</span></td><td class="num">${pp(s.reach)}</td>${R.map(({ r }, k) => `<td class="num">${s.rounds[r].win == null ? (k === 0 && s.seed <= sim.byes ? '<span class="muted">bye</span>' : '–') : pp(s.rounds[r].win)}</td>`).join('')}<td class="num">${pp(s.final)}</td><td class="num"><b>${pp(s.title)}</b></td>${R.map(({ r }) => `<td class="small">${oppTxt(s.rounds[r].opp)}</td>`).join('')}</tr>`),
  ).replace('<div class="table-wrap">', '<div class="table-wrap m-seeds">') : '<p class="muted">This team misses the playoffs in every world.</p>';
  const meets = R.flatMap(({ r, weeks }) => {
    const list = (C.meets[r] || []).filter((m) => m.meet >= 0.003);
    if (!list.length) return [];
    const one = (B.wsBy[weeks[0]]?._h2h) || (B.wsBy[weeks[0]] ? (B.wsBy[weeks[0]]._h2h = weekMatrix(B.wsBy[weeks[0]])) : null);
    return [`<tr class="divider"><td colspan="4">${roundName(sim, r)} · Week ${weeks.join('–')}</td></tr>`,
      ...list.map((m) => `<tr><td>${K.chip(m.rid)}</td><td class="prob">${probBar(m.meet)} ${pp(m.meet)}</td><td class="num"><b>${m.n >= 40 ? pp(m.win) : '–'}</b></td><td class="num muted">${one ? pp(one[selRid]?.[m.rid]) : '–'}</td></tr>`)];
  });
  const meetTable = meets.length ? plainTable(['Opponent', 'They meet in', ['Win when they meet', 'num', 'Win rate in the worlds where this game happens. Blank when it happens too rarely to say.'], ['Any-week win odds', 'num', 'Chance to outscore this team in that week across all simulations of it']], meets) : '';

  return `${section(`Head-to-head win odds · ${B.weekLabel(wk)}`, 'Each cell: chance the row team outscores the column team that week', `<div class="filters">${seg(B.playoffWeeks.map((w) => [w, B.weekLabel(w)]), wk, (k) => href(selRid, k))}</div>${matrix}`)}
    ${section(`${esc(K.name(selRid))}: title odds by seed`, 'Counted from the worlds where the team lands on each seed', `<div class="filters">${seg(cont.map((c) => [c.rid, esc(c.name)]), selRid, (k) => href(k, wk))}</div>${seeds}
      <h3 class="m-sub">Who they would have to beat</h3>${meetTable || '<p class="muted">No playoff games in any world.</p>'}<p class="muted small foot">${NOISE}</p>`)}`;
}

/* ------------------------------------------------------------ dependency */
async function tabDependency(ctx, K, wkArg) {
  const B = await worldCtx(ctx), { sim, stats } = B;
  if (!B.weeks.length) return section('Roster dependency', '', '<p class="muted">No weeks are left to simulate.</p>');
  const wk = B.weeks.includes(Number(wkArg)) ? Number(wkArg) : B.weeks[0];
  const ws = B.wsBy[wk], inPo = !!B.roundOf(wk);
  const rows = (ws._dep ||= dependency(ws, (rid) => (inPo ? stats.byRid[rid].playoff : 1)));
  const cols = [
    { key: 'team', label: 'Team', sort: (r) => K.name(r.rid).toLowerCase(), render: (r) => K.chip(r.rid) },
    { key: 'mean', label: 'Proj', num: true, render: (r) => `<b>${fmt1(r.mean)}</b>` },
    { key: 'sd', label: '± SD', num: true, render: (r) => fmt1(r.sd) },
    { key: 'nEff', label: 'Effective players', num: true, title: `How many equally-important starters would produce the same spread. Lower = the week rides on fewer players (${ws.teams[0]?.starters.length || 9} starters max).`, render: (r) => fmt(r.nEff, 2) },
    { key: 'top1', label: 'Top-1 share', num: true, title: "Share of the team's swing that comes from its single most influential starter", render: (r) => pp(r.top1) },
    { key: 'top3', label: 'Top-3 share', num: true, render: (r) => pp(r.top3) },
    { key: 'k50', label: 'Players for 50%', num: true, title: 'How many starters account for half of the swing', render: (r) => r.k50 },
    { key: 'names', label: 'Biggest swing players', sort: (r) => r.top.map(K.pname).join(), render: (r) => `<span class="small">${r.top.map((pid) => esc(K.pname(pid))).join(' · ')}</span>` },
    { key: 'win', label: 'Win vs field', num: true, title: inPo ? 'Chance to outscore another team this week, weighting opponents by their playoff odds' : 'Chance to outscore a random other team this week', render: (r) => pp(r.win) },
    { key: 'bust', label: 'If top 3 bust', num: true, render: (r) => `<span class="neg-t">${pp(r.bust)}</span>` },
    { key: 'boom', label: 'If top 3 boom', num: true, render: (r) => `<span class="pos-t">${pp(r.boom)}</span>` },
    { key: 'swing', label: 'Swing', num: true, sort: (r) => r.boom - r.bust, render: (r) => fmt1((r.boom - r.bust) * 100) },
  ];
  const t1 = sortableTable(cols, rows, { initial: { key: 'mean', dir: -1 }, rowAttr: (r) => K.meAttr(r.rid) });

  const lev = (sim._lev ||= leverage(sim, B.wsBy));
  const reg = sim.regWeeks.length > 0;
  const starters = [...lev].sort((a, b) => (b.chBoom - b.chBust) - (a.chBoom - a.chBust)).slice(0, 60);
  const cols2 = [
    { key: 'name', label: 'Player', sort: (r) => K.pname(r.pid).toLowerCase(), render: (r) => K.pl(r.pid, K.pname(r.pid)) },
    { key: 'team', label: 'Team', sort: (r) => K.name(r.rid).toLowerCase(), render: (r) => `<span class="${K.isMe(r.rid) ? 'm-me' : ''}">${esc(K.name(r.rid))}</span>` },
    { key: 'mean', label: `Wk ${B.weeks[0]} proj`, num: true, render: (r) => fmt1(r.mean) },
    { key: 'sd', label: '± SD', num: true, render: (r) => fmt1(r.sd) },
    { key: 'p90', label: '10th–90th', num: true, render: (r) => `${fmt1(r.p10)}–${fmt1(r.p90)}` },
    { key: 'p20', label: '20+ pts', num: true, title: 'Chance of a 20-point game', render: (r) => pp(r.p20, 0) },
    { key: 'share', label: '% of team swing', num: true, render: (r) => pp(Math.max(0, r.share)) },
    ...(reg ? [
      { key: 'poBust', label: 'Playoffs if he busts', num: true, render: (r) => `<span class="neg-t">${pp(r.poBust)}</span>` },
      { key: 'poBoom', label: 'Playoffs if he booms', num: true, render: (r) => `<span class="pos-t">${pp(r.poBoom)}</span>` },
    ] : []),
    { key: 'chBust', label: 'Title if he busts', num: true, title: "His team's title odds in the worlds where his points over the remaining weeks land in his bottom quarter", render: (r) => `<span class="neg-t">${pp(r.chBust)}</span>` },
    { key: 'chBoom', label: 'Title if he booms', num: true, title: "His team's title odds in the worlds where his points over the remaining weeks land in his top quarter", render: (r) => `<span class="pos-t">${pp(r.chBoom)}</span>` },
    { key: 'swing', label: 'Title swing', num: true, sort: (r) => r.chBoom - r.chBust, render: (r) => `<b>${fmt1((r.chBoom - r.chBust) * 100)}</b>` },
  ];
  const t2 = sortableTable(cols2, starters, { initial: { key: 'swing', dir: -1 }, rowAttr: (r) => K.meAttr(r.rid) });

  return {
    html: `${section(`How few players each team depends on · ${B.weekLabel(wk)}`, '"Bust" and "boom" mean the top three combine for a bottom-quarter or top-quarter week', `<div class="filters">${seg(B.weeks.map((w) => [w, B.weekLabel(w)]), wk, (k) => `#/model/dependency/${k}`)}</div>${t1.html}<p class="muted small foot">A starter's share is how much of the team's week-to-week swing moves with his own score, so teammates in the same NFL game count for more than their own spread.</p>`)}
    ${section('Highest-leverage starters', `Top ${starters.length} of ${lev.length} starters by how far they move their own team's title odds · Weeks ${sim.weeks[0]}–${sim.weeks[sim.weeks.length - 1]}`, `${t2.html}<p class="muted small foot">"Busts" and "booms" are the quarter of worlds where his points across the remaining weeks are lowest and highest. Each quarter is ${(sim.trials / 4).toLocaleString()} worlds, so swings of two or three points are noise.</p>`)}`,
    mount: () => { t1.mount(); t2.mount(); },
  };
}

/* ----------------------------------------------------------- projections */
// Sleeper's pre-game projection for the lineup each team actually started, for every finished week.
async function pastProjections(S) {
  const key = `hw-pastproj:${S.id}:${S.completed}`;
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c) return c; } catch { /* ignore */ }
  const out = {};
  await Promise.all(Array.from({ length: S.completed }, (_, i) => i + 1).map(async (w) => {
    const rows = await api.projections(S.season, w).catch(() => null);
    if (!rows?.length) return;
    const by = new Map(rows.map((r) => [r.player_id, scorePoints(r.stats, S.scoring)]));
    out[w] = Object.fromEntries((S.matchups[w] || []).map((m) => [m.roster_id, (m.starters || []).reduce((s, pid) => s + (by.get(pid) || 0), 0)]));
  }));
  try { localStorage.setItem(key, JSON.stringify(out)); } catch { /* ignore */ }
  return out;
}
async function tabProjections(ctx, K, ridArg) {
  const [B, past] = await Promise.all([worldCtx(ctx), pastProjections(ctx.S)]);
  const { S, sim } = B;
  const order = S.standings.map((t) => t.rid);
  const selRid = order.some((r) => String(r) === String(ridArg)) ? Number(ridArg) : (order.includes(K.meRid) ? K.meRid : order[0]);
  const weeks = Array.from({ length: S.lastWeek }, (_, i) => i + 1), cut = S.regEnd;
  const cell = (rid, w) => {
    if (w <= S.completed) { const m = (S.matchups[w] || []).find((x) => x.roster_id === rid); return m ? { w, played: true, pts: m.points || 0, proj: past[w]?.[rid] ?? null } : null; }
    const d = sim.dists[w]?.[rid]; return d?.mean != null ? { w, played: false, proj: d.mean, sd: d.sd, x: B.wsBy[w]?.byRid.get(rid) } : null;
  };
  const heat = `<div class="table-wrap"><table class="data heat weekly"><thead><tr><th>Team</th>${weeks.map((w) => `<th class="num ${w === cut ? 'cut' : ''}">${w}</th>`).join('')}</tr></thead><tbody>${order.map((rid) => `<tr ${K.meAttr(rid)}><td>${K.chip(rid)}</td>${weeks.map((w) => {
    const c = cell(rid, w), cls = w === cut ? 'cut' : '';
    if (!c) return `<td class="hc ${cls}"><span class="muted">·</span></td>`;
    if (c.played) {
      if (c.proj == null) return `<td class="hc ${cls}" data-tip="${esc(`Week ${w}: scored ${fmt1(c.pts)}`)}">${Math.round(c.pts)}</td>`;
      const d = c.pts - c.proj;
      return `<td class="hc ${cls}" style="background:${divColor(Math.max(-1, Math.min(1, d / 45)))};color:#eef3fb" data-tip="${esc(`Week ${w}: Sleeper projected ${fmt1(c.proj)} · scored ${fmt1(c.pts)} (${signed(d)})`)}">${Math.round(c.pts)}</td>`;
    }
    return `<td class="hc m-future ${cls}" data-tip="${esc(`Week ${w}: simulated average ${fmt1(c.proj)} ± ${fmt1(c.sd)}${c.x ? ` · 10th–90th percentile ${fmt(c.x.p10, 0)}–${fmt(c.x.p90, 0)}` : ''}`)}">${Math.round(c.proj)}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>`;

  const diffs = order.map((rid) => { const d = weeks.map((w) => cell(rid, w)).filter((c) => c?.played && c.proj != null).map((c) => c.pts - c.proj); return { rid, avg: mean(d), n: d.length, d }; });
  const all = diffs.flatMap((d) => d.d), mae = mean(all.map(Math.abs)), bias = mean(all);
  const bars = barList([...diffs].sort((a, b) => b.avg - a.avg).map((d) => ({
    label: esc(K.name(d.rid)), value: d.avg, color: d.avg >= 0 ? 'var(--s1)' : 'var(--s8)', text: signed(d.avg),
    tip: `${esc(K.name(d.rid))}: ${signed(d.avg)} pts per week vs projection over ${d.n} weeks`,
  })), { fmtV: (v) => signed(v) });

  const sw = weeks.map((w) => cell(selRid, w)).filter(Boolean);
  const chart = lineChart({
    xs: weeks,
    series: [
      { name: 'Projected', color: 'var(--text-3)', dash: true, dots: false, values: sw.filter((c) => c.proj != null).map((c) => ({ x: c.w, y: c.proj })) },
      { name: 'Scored', color: 'var(--s1)', values: sw.filter((c) => c.played).map((c) => ({ x: c.w, y: c.pts })) },
    ],
  });
  const fut = sw.filter((c) => !c.played && c.x);
  const futTable = fut.length ? plainTable(['Week', ['Sim average', 'num'], ['± SD', 'num'], ['10th–90th', 'num'], ['Sleeper', 'num', 'Sum of Sleeper\'s projections for the lineup the simulation uses'], ['A starter sits', 'num'], 'Lineup used'],
    fut.map((c) => `<tr><td>${B.weekLabel(c.w)}</td><td class="num"><b>${fmt1(c.proj)}</b></td><td class="num muted">${fmt1(c.sd)}</td><td class="num">${fmt(c.x.p10, 0)}–${fmt(c.x.p90, 0)}</td><td class="num muted">${fmt1(c.x.sleeper)}</td><td class="num">${pp(c.x.inj.anySit, 0)}</td><td class="small muted">${c.x.lineupSrc === 'set' ? 'As set on Sleeper' : 'Highest projected'}</td></tr>`)) : '';

  return `${section('Projected vs actual by week', 'Played weeks show the actual score, blue = beat Sleeper\'s projection, red = fell short · later weeks show the simulated average', `${heat}<p class="muted small foot">${all.length ? `Sleeper's projections were off by ${fmt1(mae)} points on average per team-week, and teams scored ${signed(bias)} points vs projection on average.` : ''} Playoff weeks are shown for every team, whether or not it is still playing.</p>`)}
    ${section('Who beats their projection', 'Average points scored minus Sleeper\'s projection for the lineup that started, played weeks', bars)}
    ${section(`${esc(K.name(selRid))}: week by week`, 'Dashed = projection going in (Sleeper for played weeks, simulated average after)', `<div class="filters">${seg(order.map((r) => [r, esc(K.name(r))]), selRid, (k) => `#/model/projections/${k}`)}</div>${chart}${futTable}`)}`;
}

/* ---------------------------------------------------------------- lineup */
async function tabLineup(ctx, K, wkArg) {
  const B = await worldCtx(ctx), { S, sim, stats } = B;
  const meRid = K.meRid;
  if (meRid == null || !B.weeks.length) return section('Lineup lab', '', `<p class="muted">${meRid == null ? `${esc(CONFIG.trackUsername)} has no team in this season.` : 'No weeks are left to simulate.'}</p>`);
  const wk = B.weeks.includes(Number(wkArg)) ? Number(wkArg) : B.weeks[0];
  const ws = B.wsBy[wk], me = esc(K.name(meRid)), round = B.roundOf(wk);
  const weekSeg = `<div class="filters">${seg(B.weeks.map((w) => [w, B.weekLabel(w)]), wk, (k) => `#/model/lineup/${k}`)}</div>`;
  const lede = `<p class="muted small m-lede">For ${me} only. Each row is a legal starting lineup scored in the same simulated games as everyone else, so a swap can win more often than a higher-projected lineup when it shares an NFL game with (or against) the opponent's players.</p>`;
  const swapLabel = (o) => {
    const tags = `${o.base ? `<span class="tag">${o.src === 'set' ? 'Set on Sleeper' : 'Current'}</span> ` : ''}${o.chalk ? '<span class="tag fa">Highest projected</span> ' : ''}`;
    if (!o.swaps.length) return `${tags}${o.base && o.chalk ? 'No changes' : ''}`;
    return `${tags}<span class="m-wrap">Start <b>${o.swaps.map((s) => esc(K.pname(s.in))).join(', ')}</b> over ${o.swaps.map((s) => esc(K.pname(s.out))).join(', ')}</span>`;
  };

  if (!round) {
    const pair = ws.pairs.find((p) => p.a.rid === meRid || p.b.rid === meRid);
    const opp = pair ? (pair.a.rid === meRid ? pair.b : pair.a) : null;
    const value = (sc) => (opp ? beats(sc, opp.score) : 0) + (S.medianGame ? beatMedian(ws, meRid, sc) : 0);
    const L = lineupOptions(ws, meRid, value);
    for (const o of L.options) { o.h2h = opp ? beats(o.score, opp.score) : null; o.med = S.medianGame ? beatMedian(ws, meRid, o.score) : null; o.val = (o.h2h || 0) + (o.med || 0); }
    const keep = new Set([L.base, ...L.options.filter((o) => o.chalk), ...[...L.options].sort((a, b) => b.val - a.val).slice(0, 10)]);
    const rows = [...keep];
    for (const o of rows) {
      if (o.base) { const s = stats.byRid[meRid]; o.po = s.playoff; o.ch = s.champ; continue; }
      const r = (await ctx.resim(S, { [wk]: { [meRid]: o.score } })).byRid[meRid]; o.po = r.playoff; o.ch = r.champ;
      await new Promise((res) => setTimeout(res, 0));
    }
    const b0 = L.base;
    const cols = [
      { key: 'lbl', label: 'Lineup', sort: (o) => o.swaps.length, render: swapLabel },
      { key: 'sleeper', label: 'Sleeper', num: true, title: 'Sum of Sleeper\'s projections', render: (o) => fmt1(o.sleeper) },
      { key: 'mean', label: 'Sim average', num: true, render: (o) => fmt1(o.mean) },
      { key: 'sd', label: '± SD', num: true, render: (o) => fmt1(o.sd) },
      ...(opp ? [{ key: 'h2h', label: 'Beat opponent', num: true, render: (o) => pp(o.h2h) }] : []),
      ...(S.medianGame ? [{ key: 'med', label: 'Beat median', num: true, render: (o) => pp(o.med) }] : []),
      { key: 'val', label: 'Expected wins', num: true, title: 'Chance to beat the opponent plus chance to beat the median', render: (o) => `<b>${fmt(o.val, 2)}</b>` },
      { key: 'dval', label: 'vs current', num: true, sort: (o) => o.val - b0.val, render: (o) => (o.base ? '<span class="muted">–</span>' : dPct(o.val - b0.val)) },
      { key: 'po', label: 'Playoffs', num: true, render: (o) => pp(o.po) },
      { key: 'ch', label: 'Title', num: true, render: (o) => pp(o.ch, 2) },
      { key: 'dch', label: 'vs current', num: true, sort: (o) => o.ch - b0.ch, render: (o) => (o.base ? '<span class="muted">–</span>' : dPct((o.ch - b0.ch) * 100)) },
    ];
    const t = sortableTable(cols, rows, { initial: { key: 'val', dir: -1 }, rowAttr: (o) => (o.base ? 'class="me"' : '') });
    return { html: section(`Week ${wk} lineup options`, `${opp ? `vs ${esc(opp.t.name)} (${fmt1(opp.mean)} ± ${fmt1(opp.sd)})` : 'No opponent this week'} · best ${rows.length} of ${L.options.length} lineups tried · ${ws.N.toLocaleString()} simulations of the week`, `${weekSeg}${lede}${t.html}<p class="muted small foot">Playoff and title odds replay all ${sim.trials.toLocaleString()} worlds with that lineup's Week ${wk} scores swapped in, so the same worlds are compared lineup against lineup. Differences of a few hundredths of a win or tenths of a point of title odds are still within simulation noise.</p>`), mount: t.mount };
  }

  const meets = (stats.byRid[meRid].meets[round.r] || []).filter((m) => m.meet >= 0.003);
  if (!meets.length) return section(`${B.weekLabel(wk)} lineup options`, '', `${weekSeg}<p class="muted">${me} do not play a ${roundName(sim, round.r).toLowerCase()} in any world.</p>`);
  const tot = meets.reduce((s, m) => s + m.meet, 0);
  const opps = meets.map((m) => ({ ...m, x: ws.byRid.get(m.rid) })).filter((m) => m.x);
  const L = lineupOptions(ws, meRid, (sc) => opps.reduce((s, m) => s + (m.meet / tot) * beats(sc, m.x.score), 0));
  const b0 = L.base;
  const rows = opps.flatMap((m) => {
    const os = m.x.score, hi = qOf(sortedCopy(os), 0.75), boom = (i) => os[i] >= hi;
    const scored = L.options.map((o) => ({ o, win: beats(o.score, os), boomWin: beats(o.score, os, boom) }));
    const base = scored.find((z) => z.o === b0);
    const top = [base, ...scored.filter((z) => z.o !== b0).sort((a, b) => b.win - a.win).slice(0, 3)];
    return [
      `<tr class="divider"><td colspan="6">vs ${esc(K.name(m.rid))} · they meet in ${pp(m.meet)} of worlds · their average ${fmt1(m.x.mean)} ± ${fmt1(m.x.sd)}</td></tr>`,
      ...top.map((z) => `<tr ${z.o.base ? 'class="me"' : ''}><td>${swapLabel(z.o)}</td><td class="num">${fmt1(z.o.mean)}</td><td class="num muted">${fmt1(z.o.sd)}</td><td class="num"><b>${pp(z.win)}</b></td><td class="num">${z.o.base ? '<span class="muted">–</span>' : dPct((z.win - base.win) * 100, 1)}</td><td class="num" data-tip="${esc('Win % in the simulations where the opponent has a top-quarter week')}">${pp(z.boomWin)}</td></tr>`),
    ];
  });
  return section(`${B.weekLabel(wk)} lineup options`, `Current lineup averages ${fmt1(b0.mean)} ± ${fmt1(b0.sd)} · the best three alternatives against each possible opponent · ${L.options.length} lineups tried`,
    `${weekSeg}${lede}${plainTable(['Lineup', ['Sim average', 'num'], ['± SD', 'num'], ['Win %', 'num'], ['vs current', 'num'], ['Win % if they boom', 'num']], rows)}<p class="muted small foot">Lineups for later weeks start from the highest-projected one. Gaps under about two points of win % are within simulation noise.</p>`);
}

/* -------------------------------------------------------------- injuries */
async function tabInjuries(ctx, K, mc, ridArg) {
  const [focus, mor] = await Promise.all([load('inj_2026_focus'), load('mor_packed')]);
  const teams = focus.teams;
  let sel = teams.find((t) => String(t.rid) === String(ridArg)) || teams.find((t) => K.isMe(t.rid)) || teams[0];

  const cols = [
    { key: 'team', label: 'Team', sort: (t) => t.dn.toLowerCase(), render: (t) => K.chip(t.rid, t.dn) },
    { key: 'mor', label: 'MOR pts', num: true, title: 'Points lost over the replacement who actually started', render: (t) => `<b>${fmt1(t.mor)}</b>` },
    { key: 'ig', label: 'In-game lost', num: true, title: 'Points lost when a starter left a game hurt', render: (t) => `${fmt1(t.ig)} <span class="muted small">(${t.ig_cnt})</span>` },
    { key: 'tot_pts', label: 'Total', num: true, render: (t) => fmt1(t.tot_pts) },
    { key: 'sg', label: 'Starter games missed', num: true, render: (t) => t.sg },
    { key: 'ppg_miss', label: 'Pts / missed game', num: true, render: (t) => fmt(t.ppg_miss, 2) },
    { key: 'act', label: 'Actual', num: true, sort: (t) => t.m_tot.act_w, render: (t) => `${t.m_tot.act_w}–${t.m_tot.act_l}` },
    { key: 'cf', label: 'If all healthy', num: true, title: 'Record if both this team and its opponents had been fully healthy every week', sort: (t) => t.m_tot.cf_w, render: (t) => `${fmt(t.m_tot.cf_w, 0)}–${fmt(t.m_tot.cf_l, 0)} <span class="small muted">(${signed(t.m_tot.cf_w - t.m_tot.act_w, 0)} W)</span>` },
    { key: 'dxw', label: 'Exp. wins from injuries', num: true, title: 'Expected wins gained (+) or lost (−) to injuries: own injuries plus opponents\' injuries', sort: (t) => t.m_tot.dxw_inj, render: (t) => `<b>${dNum(t.m_tot.dxw_inj, 2)}</b>` },
    { key: 'own', label: 'Own injuries', num: true, sort: (t) => t.m_tot.own_drag, render: (t) => dNum(t.m_tot.own_drag, 2) },
    { key: 'opp', label: 'Opp. injuries', num: true, sort: (t) => t.m_tot.opp_luck, render: (t) => dNum(t.m_tot.opp_luck, 2) },
  ];
  const table = sortableTable(cols, teams, { initial: { key: 'mor', dir: -1 }, rowAttr: (t) => K.meAttr(t.rid) });

  const bars = barList([...teams].sort((a, b) => b.m_tot.dxw_inj - a.m_tot.dxw_inj).map((t) => ({
    label: esc(t.dn), value: t.m_tot.dxw_inj, color: t.m_tot.dxw_inj >= 0 ? 'var(--s1)' : 'var(--s8)', text: signed(t.m_tot.dxw_inj, 2),
    tip: `${esc(t.dn)}: ${signed(t.m_tot.dxw_inj, 2)} expected wins (own injuries ${signed(t.m_tot.own_drag, 2)}, opponents' injuries ${signed(t.m_tot.opp_luck, 2)})`,
  })), { fmtV: (v) => signed(v, 2) });

  const starters = sel.starters || [];
  const starterTable = starters.length ? plainTable(
    ['Starter', ['Games', 'num'], ['MOR pts', 'num'], ['Healthy avg', 'num'], ['Replacement avg', 'num'], 'Weeks out', 'Who filled in'],
    starters.map((s) => `<tr><td>${K.pl(s.pid, s.name, s.pos)}</td><td class="num">${s.g}</td><td class="num"><b>${fmt1(s.mor)}</b></td><td class="num">${fmt1(s.inj_avg)}</td><td class="num">${fmt1(s.rep_avg)}</td><td class="small">${(s.wks || []).join(', ')}${s.notes ? ` <span class="muted">· ${esc(s.notes)}</span>` : ''}</td><td class="small muted m-wrap">${esc(s.reps || '')}</td></tr>`),
  ) : '<p class="muted">No starter games missed.</p>';
  const flips = sel.m_tot.flips || [];
  const flipList = flips.length ? plainTable(
    ['Week', 'Game', ['Actual', 'num'], ['Margin', 'num'], ['Margin if healthy', 'num'], ['Own pts lost', 'num'], ['Opp pts lost', 'num'], 'Effect'],
    flips.map((f) => `<tr><td>${f.wk}</td><td>${f.kind === 'MED' ? 'vs league median' : `vs ${esc(f.opp)}`}</td><td class="num">${fmt1(f.act_sc)}–${fmt1(f.opp_sc)}</td><td class="num">${dNum(f.act_mrg)}</td><td class="num">${dNum(f.cf_mrg)}</td><td class="num">${fmt1(f.own_inj)}</td><td class="num">${fmt1(f.opp_inj)}</td><td>${f.delta < 0 ? '<span class="neg-t">Injuries cost a win</span>' : '<span class="pos-t">Injuries handed a win</span>'}</td></tr>`),
  ) : '<p class="muted">No result would have flipped with everyone healthy.</p>';
  const igp = sel.ig_players || [];
  const igList = igp.length ? `<p class="small muted foot">Left a game hurt: ${igp.map((g) => `${esc(g.name)} (Week ${g.wk}, ${esc(g.inj || 'injury')}, ${fmt1(g.lost)} pts under projection)`).join(' · ')}</p>` : '';

  const all = mor.all_time.map((r) => ({
    rid: num(r.roster_id), dn: r.username, tot: num(r.total_3yr_mor_pts), sg: num(r.total_3yr_starter_games_missed), ppg: num(r.ppg_mor_per_game_missed_3yr),
    y24: num(r.mor_2024), y25: num(r.mor_2025), y26: num(r.mor_2026), po: num(r.playoff_mor_pts_2024_2025), wk: num(r.mor_per_matchup_week_3yr),
  }));
  const maxY = Math.max(...all.flatMap((r) => [r.y24, r.y25, r.y26]));
  const heatCell = (v) => `<td class="num hc" style="background:${seqColor((v || 0) / maxY)};color:${seqText((v || 0) / maxY)}">${fmt1(v)}</td>`;
  const allTable = `<div class="table-wrap"><table class="data heat"><thead><tr><th>Team</th><th class="num">2024</th><th class="num">2025</th><th class="num">2026</th><th class="num">3-year MOR</th><th class="num">Starter games missed</th><th class="num">Pts / missed game</th><th class="num">Per week</th><th class="num">Playoff MOR '24–'25</th></tr></thead><tbody>${[...all].sort((a, b) => b.tot - a.tot).map((r) => `<tr ${K.meAttr(r.rid)}><td>${K.chip(r.rid, r.dn)}</td>${heatCell(r.y24)}${heatCell(r.y25)}${heatCell(r.y26)}<td class="num"><b>${fmt1(r.tot)}</b></td><td class="num">${r.sg}</td><td class="num">${fmt(r.ppg, 2)}</td><td class="num">${fmt(r.wk, 2)}</td><td class="num">${fmt1(r.po)}</td></tr>`).join('')}</tbody></table></div>`;

  return {
    html: `${section('2026 injury cost', 'Weeks 1–12 · league average ' + fmt1(focus.avg?.mor) + ' MOR points', `<p class="muted small m-lede">MOR ("missed over replacement") is the points a team lost because an injured starter sat: his healthy projection minus what the replacement who actually started was projected for.</p>${table.html}`)}
    ${section('Wins gained or lost to injuries', 'Expected wins with actual injuries minus expected wins with everyone healthy', bars)}
    ${section(`${esc(sel.dn)}: who was missed`, esc(sel.tn || ''), `<div class="filters">${seg(teams.map((t) => [t.rid, esc(t.dn)]), sel.rid, (k) => `#/model/injuries/${k}`)}</div>${starterTable}${igList}<h3 class="m-sub">Results that injuries flipped</h3>${flipList}`)}
    ${section('Three-year injury ledger', '2024–2026 MOR points by season', allTable)}`,
    mount: table.mount,
  };
}

/* ---------------------------------------------------------------- market */
async function tabMarket(ctx, K, mc, sub = 'values') {
  const ks = await load('ktc_stack_arbitrage');
  const SUBS = [['values', 'Player values'], ['stacks', 'Two-player stacks'], ['buys', `${CONFIG.trackUsername} buy targets`], ['trades', 'Fair trade ideas']];
  if (!SUBS.some((s) => s[0] === sub)) sub = 'values';
  const ktc = (v) => Number(v).toLocaleString('en-US');
  const note = `<p class="muted small m-lede">KTC = KeepTradeCut dynasty trade value (0–9,999). ${esc(ks.scale_note || '')}. The league trade deadline was Week ${esc(ks.trade_deadline)}, so trade ideas here are for reference and the offseason.</p>`;
  const head = `${note}<div class="filters">${seg(SUBS, sub, (k) => `#/model/market/${k}`)}</div>`;
  let body, mount = null, title, subtitle;

  if (sub === 'values') {
    const cols = [
      { key: 'name', label: 'Player', sort: (r) => r.name.toLowerCase(), render: (r) => K.pl(r.pid, r.name, r.pos) },
      { key: 'owner', label: 'Team', sort: (r) => (r.owner || '').toLowerCase(), render: (r) => `<span class="${K.isMe(r.rid) ? 'm-me' : ''}">${esc(r.owner || 'Free agent')}</span>` },
      { key: 'age', label: 'Age', num: true, render: (r) => fmt1(r.age) },
      { key: 'pos_rank', label: 'Rank', num: true, sort: (r) => -(parseInt(String(r.pos_rank).replace(/\D/g, ''), 10) || 999), render: (r) => esc(r.pos_rank) },
      { key: 'ktc', label: 'KTC value', num: true, render: (r) => `<b>${ktc(r.ktc)}</b>` },
      { key: 'mu', label: 'Proj / game', num: true, render: (r) => fmt1(r.mu) },
      { key: 'p90', label: 'Top-10% game', num: true, render: (r) => fmt1(r.p90) },
      { key: 'mu_per_1k_ktc', label: 'Pts per 1k KTC', num: true, title: 'Projected points per 1,000 KTC of trade value: higher = cheaper production', render: (r) => fmt(r.mu_per_1k_ktc, 2) },
      { key: 'p90_per_1k_ktc', label: 'Ceiling per 1k KTC', num: true, render: (r) => fmt(r.p90_per_1k_ktc, 2) },
    ];
    const t = sortableTable(cols, ks.single_players, { initial: { key: 'ktc', dir: -1 }, rowAttr: (r) => K.meAttr(r.rid) });
    title = 'Trade value vs production'; subtitle = `${ks.single_players.length} players · sort by "Pts per 1k KTC" to find cheap production`;
    body = t.html; mount = t.mount;
  } else if (sub === 'stacks') {
    const rows = ks.stacks;
    const sc = xyScatter({
      points: rows.map((s) => ({ x: s.ktc_sum, y: s.p95, rank: s.p95, label: `${s.name1.split(' ').slice(-1)[0]} + ${s.name2.split(' ').slice(-1)[0]}`, tip: `<div class="tip-title">${esc(s.name1)} + ${esc(s.name2)} (${esc(s.tm1)})</div>${ktc(s.ktc_sum)} KTC · proj ${fmt1(s.mu_sum)} · top-5% week ${fmt1(s.p95)}` })),
      xLabel: 'Combined KTC value (lower = cheaper)', yLabel: 'Top-5% combined week (pts)', xFmt: (v) => `${(v / 1000).toFixed(0)}k`,
    });
    const cols = [
      { key: 'pair', label: 'Pair', sort: (r) => r.name1.toLowerCase(), render: (r) => `<b>${esc(r.name1)}</b> ${posBadge(r.pos1)} + <b>${esc(r.name2)}</b> ${posBadge(r.pos2)} <span class="muted small">${esc(r.tm1)}</span>` },
      { key: 'own', label: 'Owned by', sort: (r) => r.own1 || '', render: (r) => `<span class="small">${esc(r.own1 === r.own2 ? r.own1 : `${r.own1 || 'FA'} / ${r.own2 || 'FA'}`)}</span>` },
      { key: 'ktc_sum', label: 'KTC', num: true, render: (r) => ktc(r.ktc_sum) },
      { key: 'mu_sum', label: 'Proj', num: true, render: (r) => fmt1(r.mu_sum) },
      { key: 'sd', label: '± SD', num: true, render: (r) => fmt1(r.sd) },
      { key: 'two_cov', label: 'Stack boost', num: true, title: 'Extra variance from the two scoring together (2 × covariance). Positive = they boom together.', render: (r) => dNum(r.two_cov, 0) },
      { key: 'p90', label: 'Top-10% week', num: true, render: (r) => fmt1(r.p90) },
      { key: 'p95', label: 'Top-5% week', num: true, render: (r) => `<b>${fmt1(r.p95)}</b>` },
      { key: 'ceil', label: 'Ceiling per 1k KTC', num: true, sort: (r) => r.p95 / r.ktc_sum, render: (r) => fmt((r.p95 / r.ktc_sum) * 1000, 2) },
    ];
    const t = sortableTable(cols, rows, { initial: { key: 'p95', dir: -1 } });
    title = 'Same-team stacks'; subtitle = `${rows.length} QB/RB/WR/TE pairs from one NFL team · upper-left = big ceiling for little trade value`;
    body = `${sc}${t.html}`; mount = t.mount;
  } else if (sub === 'buys') {
    const B = ks.dchu_buy_sim, b0 = B.baseline;
    const cols = [
      { key: 'name', label: 'Player', sort: (r) => r.name.toLowerCase(), render: (r) => K.pl(r.pid, r.name, r.pos) },
      { key: 'owner', label: 'Seller', sort: (r) => r.owner.toLowerCase(), render: (r) => `${esc(r.owner)} <span class="muted small">${esc(r.seller_tier || '')}</span>` },
      { key: 'ktc', label: 'KTC', num: true, render: (r) => ktc(r.ktc) },
      { key: 'po_mu', label: 'Playoff proj', num: true, render: (r) => fmt1(r.po_mu) },
      { key: 'd_po', label: 'Δ playoffs', num: true, render: (r) => dPct(r.d_po) },
      { key: 'ch', label: 'New title %', num: true, render: (r) => p1(r.ch, 2) },
      { key: 'd_ch', label: 'Δ title', num: true, render: (r) => `<b>${dPct(r.d_ch)}</b>` },
      { key: 'roi_ch_per_1k', label: 'Δ title per 1k KTC', num: true, render: (r) => fmt(r.roi_ch_per_1k, 2) },
      { key: 'rep', label: 'Would replace', sort: (r) => r.replaced_note || '', render: (r) => `<span class="small muted">${esc(r.replaced_note || '')}</span>` },
    ];
    const t = sortableTable(cols, B.singles, { initial: { key: 'd_ch', dir: -1 } });
    const combos = plainTable(['Two-player package', 'Sellers', ['KTC', 'num'], ['Δ playoffs', 'num'], ['New title %', 'num'], ['Δ title', 'num'], ['Δ title per 1k KTC', 'num']],
      (B.combos || []).map((c) => `<tr><td class="m-wrap"><b>${esc(c.names)}</b> <span class="muted small">${esc(String(c.label || '').split(':')[0])}</span></td><td class="small">${esc(c.owners)}</td><td class="num">${ktc(c.ktc)}</td><td class="num">${dPct(c.d_po)}</td><td class="num">${p1(c.ch, 2)}</td><td class="num"><b>${dPct(c.d_ch)}</b></td><td class="num">${fmt(c.roi_ch_per_1k, 2)}</td></tr>`));
    title = `What adding one player does to ${esc(CONFIG.trackUsername)}'s odds`; subtitle = `Baseline when this was run: ${p1(b0.po)} playoffs · ${p1(b0.ch, 2)} title`;
    body = `${t.html}<h3 class="m-sub">Packages</h3>${combos}`; mount = t.mount;
  } else {
    const F = ks.fair_trades, b0 = F.baseline;
    const CAT = { ir_arb: 'Injured-star swap', bench_arb: 'Bench surplus', win_win: 'Win-win', youth_pivot: 'Youth for production', pick_arb: 'Picks for production' };
    const cols = [
      { key: 'cat', label: 'Type', sort: (r) => r.cat, render: (r) => `<span class="tag">${esc(CAT[r.cat] || r.cat)}</span>` },
      { key: 'partner', label: 'Partner', sort: (r) => r.partner.toLowerCase(), render: (r) => `${esc(r.partner)} <span class="muted small">${p1(r.p_po0, 0)} playoffs</span>` },
      { key: 'give', label: `${CONFIG.trackUsername} gives`, sort: (r) => r.give_lbl, render: (r) => `<span class="m-wrap">${esc(r.give_lbl)} <span class="muted small">${ktc(r.ktc_give)}</span></span>` },
      { key: 'get', label: 'Gets', sort: (r) => r.get_lbl, render: (r) => `<span class="m-wrap"><b>${esc(r.get_lbl)}</b> <span class="muted small">${esc(r.get_pos_tm || '')} · ${ktc(r.ktc_get)}</span></span>` },
      { key: 'ktc_diff', label: 'KTC diff', num: true, title: 'KTC given minus KTC received', render: (r) => signed(r.ktc_diff, 0) },
      { key: 'ch14', label: 'New title %', num: true, render: (r) => p1(r.ch14, 2) },
      { key: 'd_ch14', label: 'Δ title', num: true, render: (r) => `<b>${dPct(r.d_ch14)}</b>` },
      { key: 'why', label: 'Why the partner says yes', sort: (r) => r.why_partner || '', render: (r) => `<span class="small muted m-wrap">${esc(r.why_partner || '')}</span>` },
    ];
    const t = sortableTable(cols, F.trades, { initial: { key: 'd_ch14', dir: -1 } });
    title = 'Value-matched trade ideas'; subtitle = `${F.trades.length} swaps within 14% KTC of even · baseline ${p1(b0.ch, 2)} title`;
    body = t.html; mount = t.mount;
  }
  return { html: section(title, subtitle, `${head}${body}`), mount };
}

/* ------------------------------------------------------------------ view */
export default async function model(ctx, tab = 'odds', a, b) {
  if (!TABS.some((t) => t[0] === tab)) tab = 'odds';
  const tabs = `<div class="filters m-tabs">${seg(TABS, tab, (k) => `#/model/${k}`)}</div>`;
  let head, out;
  try {
    if (SNAPSHOT.has(tab)) {
      const mc = await load('monte_carlo_results');
      const K = kit(ctx, mc);
      head = `<div class="m-head">${tabs}<p class="muted small">This tab is a saved snapshot from the Antigravity model, as of ${esc(mc.as_of)}. It is not live and is not built from the simulation. Rerun <code>tools/sync_model.sh</code> to refresh.${K.live ? '' : ' Team data is for the 2026 season.'}</p></div>`;
      out = await (tab === 'injuries' ? tabInjuries : tabMarket)(ctx, K, mc, a, b);
    } else if (!ctx.canSim()) {
      head = `<div class="m-head">${tabs}</div>`;
      out = section('Nothing left to simulate', '', `<p class="muted">${ctx.S.complete ? 'This season is finished, so there are no remaining games to build worlds from.' : 'Worlds are built once at least one week has been played.'} Injury history and Trade market are still available above.</p>`);
    } else {
      const K = kit(ctx, null), sim = await ctx.sim(ctx.S);
      const w0 = sim.weeks[0], w1 = sim.weeks[sim.weeks.length - 1], n = Object.values(sim.dists[w0] || {}).find((d) => d?.score?.length)?.score.length;
      head = `<div class="m-head">${tabs}<p class="muted small">Built from ${sim.trials.toLocaleString()} worlds. Each world is one complete version of the rest of the season, played in order: the NFL games of Week ${w0} snap by snap, then Week ${w0 + 1} starting from the injuries that world's Week ${w0} left behind, and so on to Week ${w1}. Every fantasy lineup is scored from those same games, then the standings and the bracket are settled. Rerun a week in <a href="#/weeklysim">Weekly Simulation</a> and these numbers follow.</p></div>`;
      out = await { odds: tabOdds, paths: tabPaths, dependency: tabDependency, projections: tabProjections, lineup: tabLineup }[tab](ctx, K, a, b);
    }
  } catch (e) {
    console.error(e);
    head ||= `<div class="m-head">${tabs}</div>`;
    out = `<div class="card error"><h2>Couldn't build this tab</h2><p>${esc(e.message)}</p></div>`;
  }
  const html = typeof out === 'string' ? out : out.html;
  return { html: `${head}${html}`, mount: typeof out === 'string' ? null : out.mount };
}
