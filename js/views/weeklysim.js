// Weekly simulation: every NFL game of the week is played snap by snap
// (js/pbp.js, run by js/weeksim.js), and the fantasy matchups are scored from
// those games. The same run feeds Matchups, Standings and Playoffs.
import { esc, fmt1, pct, teamChip, playerCell, posBadge, sortableTable, signed, ordinal } from '../util.js';
import { probBar } from '../charts.js';
import { CONFIG } from '../config.js';
import { mean, summarize, share, corr } from '../weeksim.js';
import { openField } from './field.js';
import { W_HIST, W_LINE, W_HIST_ALONE } from '../gamepriors.js';
import { PROP_W } from '../propcal.js';
import { EQUITY_W } from '../equity.js';
import * as P from '../pbp.js';
import { typicalCv, SPREAD_K, AVAIL } from '../volatility.js';
import { MEDIAN_MARKETS } from '../props.js';

const TRIALS = [1000, 2500, 5000, 10000];
const C1 = 'var(--s1)', C2 = 'var(--s2)';
const POS_COLOR = { QB: '#ff7c95', RB: '#4ce3b3', WR: '#59b7ff', TE: '#ffb44a' };
let uid = 0;

/* ----------------------------------------------------------------- charts */
function hist(arr, lo, hi, step) {
  const nb = Math.max(1, Math.round((hi - lo) / step)), h = new Float64Array(nb);
  for (let i = 0; i < arr.length; i++) { let b = Math.floor((arr[i] - lo) / step); if (b < 0) b = 0; else if (b >= nb) b = nb - 1; h[b]++; }
  for (let b = 0; b < nb; b++) h[b] /= arr.length || 1;
  return h;
}
function smooth(pts, base, top) {
  const cy = (y) => Math.min(base, Math.max(top, y)).toFixed(1);
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    d += `C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)},${cy(p1[1] + (p2[1] - p0[1]) / 6)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)},${cy(p2[1] - (p3[1] - p1[1]) / 6)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}
const niceStep = (span, n, opts = [0.5, 1, 2, 2.5, 5, 7, 10, 14, 20, 25, 50, 100]) => opts.find((s) => span / s <= n) || opts[opts.length - 1];

/**
 * Distribution curves on a shared axis. series: [{ name, color, arr | h, mean,
 * mark (an actual result), from (shade everything at or above this value) }]
 */
function distSvg({ series, lo, hi, step, yMax, unit = 'points', W = 360, H = 132, tick, last = '' }) {
  const m = { l: 8, r: 8, t: 8, b: 26 }, base = H - m.b, nb = Math.max(1, Math.round((hi - lo) / step));
  const hs = series.map((s) => s.h || hist(s.arr, lo, hi, step));
  const top = yMax || Math.max(1e-6, ...hs.map((h) => Math.max(...h)));
  const X = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r), Y = (p) => base - Math.min(1, p / top) * (base - m.t);
  const valAt = (h, v) => { const f = (v - lo) / step - 0.5, i = Math.max(0, Math.min(nb - 1, Math.floor(f))), j = Math.min(nb - 1, i + 1), t = Math.max(0, Math.min(1, f - i)); return h[i] * (1 - t) + h[j] * t; };
  const id = `wsd${++uid}`;
  let defs = '', body = '', marks = '';
  series.forEach((s, k) => {
    const h = hs[k], pts = Array.from(h, (p, b) => [X(lo + (b + 0.5) * step), Y(p)]);
    if (pts.length < 2) return;
    const line = smooth(pts, base, m.t), area = `${line}L${pts[pts.length - 1][0].toFixed(1)},${base}L${pts[0][0].toFixed(1)},${base}Z`;
    body += `<path d="${area}" fill="${s.color}" opacity=".13"/>`;
    if (s.from != null) {
      const x = X(Math.min(hi, Math.max(lo, s.from)));
      defs += `<clipPath id="${id}c${k}"><rect x="${x.toFixed(1)}" y="0" width="${W}" height="${H}"/></clipPath>`;
      body += `<path d="${area}" fill="${s.color}" opacity=".4" clip-path="url(#${id}c${k})"/>`;
      marks += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${m.t - 4}" y2="${base}" stroke="var(--text-2)" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    }
    body += `<path d="${line}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (s.mean != null && s.mean > lo && s.mean < hi) body += `<line x1="${X(s.mean).toFixed(1)}" x2="${X(s.mean).toFixed(1)}" y1="${base}" y2="${Y(valAt(h, s.mean)).toFixed(1)}" stroke="${s.color}" stroke-width="1.5" stroke-dasharray="2 3"/>`;
    if (s.mark != null) {
      const x = X(Math.min(hi, Math.max(lo, s.mark)));
      marks += `<g data-tip="${esc(`<div class="tip-title">${esc(s.name)}</div>Actual score <b>${fmt1(s.mark)}</b>`)}"><circle cx="${x.toFixed(1)}" cy="${base}" r="11" fill="transparent"/><path d="M${x.toFixed(1)},${base - 6}l5.5,6l-5.5,6l-5.5,-6Z" fill="${s.color}" stroke="var(--bg)" stroke-width="2"/></g>`;
    }
  });
  const ts = tick || niceStep(hi - lo, 6, [5, 7, 10, 14, 20, 25, 50, 100]);
  let axis = `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${base}" y2="${base}"/>`;
  for (let v = Math.ceil(lo / ts) * ts; v <= hi + 1e-9; v += ts) axis += `<text class="axis" x="${X(v).toFixed(1)}" y="${H - 7}" text-anchor="middle">${v}${v + ts > hi + 1e-9 ? last : ''}</text>`;
  let bands = '';
  for (let b = 0; b < nb; b++) {
    const a = lo + b * step, z = a + step;
    const rows = series.map((s, k) => `<div class="tip-row"><span class="sw" style="background:${s.color}"></span>${esc(s.name)}<b>${(hs[k][b] * 100).toFixed(1)}%</b></div>`).join('');
    const title = b === nb - 1 && last ? `${a}${last} ${unit}` : `${a}–${z} ${unit}`;
    bands += `<rect class="band" x="${X(a).toFixed(1)}" y="${m.t}" width="${(X(z) - X(a)).toFixed(1)}" height="${base - m.t}" data-tip="${esc(`<div class="tip-title">${title}</div>${rows}`)}"/>`;
  }
  return `<svg class="chart ws-dist" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.name).join(' and '))}: share of simulations by ${unit}"><defs>${defs}</defs>${body}${axis}${bands}${marks}</svg>`;
}
const sw = (c) => `<i class="ws-sw" style="background:${c}"></i>`;
const splitBar = (p, tip) => `<div class="ws-split" data-tip="${esc(tip)}"><span style="flex:${Math.max(0.02, p)};background:${C1}"></span><span style="flex:${Math.max(0.02, 1 - p)};background:${C2}"></span></div>`;

/* --------------------------------------------------------- fantasy teams */
function matchupTable(res, S) {
  const { pairs, teams, backtest } = res;
  const head = `<tr><th>Team</th><th class="num" title="Sum of Sleeper's projections for this lineup">Sleeper</th><th class="num">Sim average</th><th class="num" title="10th to 90th percentile">Likely range</th>${pairs.length ? '<th>Win</th>' : ''}${S.medianGame ? '<th class="num" title="Chance to finish in the top half of the league this week">Beat median</th>' : ''}${pairs.length && S.medianGame ? '<th class="num" title="Win the matchup and beat the median">2–0 week</th>' : ''}${backtest ? '<th class="num">Actual</th>' : ''}</tr>`;
  const row = (x, extra) => {
    const pctile = x.actual != null ? share(x.score, (v) => v < x.actual) : null;
    return `<tr><td>${teamChip(x.t, { size: 22, sub: x.lineupSrc === 'best' ? 'best projected lineup' : x.lockedN ? `${x.lockedN} already played` : esc(x.t.handle) })}</td>
      <td class="num muted">${fmt1(x.sleeper)}</td><td class="num"><b>${fmt1(x.mean)}</b></td><td class="num muted">${fmt1(x.p10)} – ${fmt1(x.p90)}</td>${extra}
      ${backtest ? `<td class="num">${x.actual != null ? `<b>${fmt1(x.actual)}</b> <span class="muted small" title="Where the actual score falls among the simulations">${ordinal(Math.round(pctile * 100))} percentile</span>` : '–'}</td>` : ''}</tr>`;
  };
  let body;
  if (pairs.length) {
    body = pairs.map((p) => `<tbody data-matchup="${res.w}:${p.a.rid}:${p.b.rid}" title="Open this matchup">${p.label ? `<tr class="divider"><td colspan="9">${esc(p.label)}</td></tr>` : ''}
      ${row(p.a, `<td class="prob">${probBar(p.pA)} <b>${pct(p.pA)}</b></td>${S.medianGame ? `<td class="num">${pct(p.a.pMed)}</td><td class="num">${pct(p.a20)}</td>` : ''}`)}
      ${row(p.b, `<td class="prob">${probBar(1 - p.pA, C2)} <b>${pct(1 - p.pA)}</b></td>${S.medianGame ? `<td class="num">${pct(p.b.pMed)}</td><td class="num">${pct(p.b20)}</td>` : ''}`)}</tbody>`).join('');
  } else {
    body = `<tbody>${[...teams].sort((a, b) => b.mean - a.mean).map((x) => row(x, S.medianGame ? `<td class="num">${pct(x.pMed)}</td>` : '')).join('')}</tbody>`;
  }
  return `<div class="table-wrap"><table class="data ws-matchups"><thead>${head}</thead>${body}</table></div>`;
}

// One small chart per matchup, all on the same axes so they can be compared.
function matchupPanels(res, S, mine) {
  const { teams, pairs } = res;
  const lo = Math.max(0, Math.floor((Math.min(...teams.map((x) => x.p10)) - 28) / 10) * 10), hi = Math.ceil((Math.max(...teams.map((x) => x.p90)) + 28) / 10) * 10, step = 10;
  const H = new Map(teams.map((x) => [x, hist(x.score, lo, hi, step)]));
  const yMax = Math.max(...[...H.values()].map((h) => Math.max(...h))) * 1.05;
  const ser = (x, color) => ({ name: x.t.name, color, h: H.get(x), mean: x.mean, mark: x.actual });
  if (!pairs.length) {
    return `<div class="ws-panels">${[...teams].sort((a, b) => b.mean - a.mean).map((x) => `<div class="ws-panel ${x === mine ? 'mine' : ''}">
      <div class="ws-vs"><span>${sw(C1)}${teamChip(x.t, { size: 18 })}</span></div>
      <div class="ws-nums"><span>average <b>${fmt1(x.mean)}</b> · ${fmt1(x.p10)}–${fmt1(x.p90)}</span>${S.medianGame ? `<span>beat median <b>${pct(x.pMed)}</b></span>` : ''}</div>
      ${distSvg({ series: [ser(x, C1)], lo, hi, step, yMax, tick: 40 })}</div>`).join('')}</div>`;
  }
  const order = [...pairs].sort((p, q) => (q.a === mine || q.b === mine) - (p.a === mine || p.b === mine));
  return `<div class="ws-panels">${order.map((p) => {
    const isMine = p.a === mine || p.b === mine;
    return `<div class="ws-panel ${isMine ? 'mine' : ''}" data-matchup="${res.w}:${p.a.rid}:${p.b.rid}" role="button" tabindex="0" title="Open this matchup">
      ${p.label || isMine ? `<div class="ws-plabel">${esc(p.label || 'Your matchup')}</div>` : ''}
      <div class="ws-vs"><span>${sw(C1)}${teamChip(p.a.t, { size: 18 })}</span><span class="r">${teamChip(p.b.t, { size: 18 })}${sw(C2)}</span></div>
      ${splitBar(p.pA, `${p.a.t.name} wins ${pct(p.pA, 1)} · ${p.b.t.name} wins ${pct(1 - p.pA, 1)}`)}
      <div class="ws-nums"><span><b>${pct(p.pA)}</b> · avg ${fmt1(p.a.mean)}</span><span>avg ${fmt1(p.b.mean)} · <b>${pct(1 - p.pA)}</b></span></div>
      ${distSvg({ series: [ser(p.a, C1), ser(p.b, C2)], lo, hi, step, yMax, tick: 40 })}</div>`;
  }).join('')}</div>`;
}

/* --------------------------------------------------------------- NFL games */
const gameAvg = (res, gi) => { const g = res.gs[gi]; return { hs: g.tc[P.TC.PTS] / res.N, as: g.tc[P.NTC + P.TC.PTS] / res.N }; };
function homeWin(res, gi) { const g = res.gs[gi]; let hw = 0; for (let i = 0; i < res.N; i++) hw += g.h[i] > g.a[i] ? 1 : g.h[i] === g.a[i] ? 0.5 : 0; return hw / res.N; }
function weatherText(res, gi, short) {
  const g = res.gs[gi], pr = res.priors[gi], n = res.N;
  if (pr.dome) return short ? 'indoors' : '<span class="muted">Indoors</span>';
  const t = `${Math.round(g.temp / n)}°F · ${Math.round(g.wind / n)} mph wind · ${pct(g.wet / n)} rain`;
  return short ? t : `${t} <span class="muted small">${esc(pr.src.toLowerCase())}</span>`;
}
function nflTable(res) {
  const n = res.N;
  const rows = res.W.games.map((G, gi) => {
    const g = res.gs[gi], { hs, as } = gameAvg(res, gi), hw = homeWin(res, gi);
    const plays = (b) => (g.tc[b + P.TC.DROP] + g.tc[b + P.TC.RUN] + g.tc[b + P.TC.KNEEL]) / n;
    const kneel = (g.tc[P.TC.KNEEL] + g.tc[P.NTC + P.TC.KNEEL]) / n;
    const l = res.gameLines[gi];
    return `<tr class="ws-game" data-g="${gi}" title="Watch a simulated ${esc(G.away)} at ${esc(G.home)} game on the field"><td><b>${esc(G.away)}</b> <span class="muted">at</span> <b>${esc(G.home)}</b></td><td class="num">${fmt1(as)} – ${fmt1(hs)}</td><td class="prob">${probBar(hw)} ${esc(G.home)} ${pct(hw)}</td>
      <td class="num">${G.home} ${signed(as - hs, 1)} · ${fmt1(hs + as)}</td><td class="num">${l ? `${G.home} ${signed(l.spread, 1)} · ${l.total}` : '<span class="muted">–</span>'}</td><td>${weatherText(res, gi)}</td><td class="num">${Math.round(plays(0) + plays(P.NTC))}</td><td class="num">${kneel.toFixed(1)}</td>
      <td><button class="btn ws-pbp">Watch</button></td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="data"><thead><tr><th>Game</th><th class="num">Average score</th><th>Home win</th><th class="num" title="Simulated spread and total points">Sim line · total</th><th class="num" title="Sportsbook spread and over/under">Betting line · total</th><th>Weather drawn</th><th class="num">Snaps</th><th class="num" title="Kneel-downs per game">Kneels</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function nflPanels(res) {
  const lo = 0, hi = 56, step = 7;
  const hs = res.gs.map((g) => [hist(g.a, lo, hi, step), hist(g.h, lo, hi, step)]);
  const yMax = Math.max(...hs.flat().map((h) => Math.max(...h))) * 1.05;
  return `<div class="ws-panels">${res.W.games.map((G, gi) => {
    const { hs: H, as: A } = gameAvg(res, gi), hw = homeWin(res, gi), l = res.gameLines[gi];
    return `<div class="ws-panel ws-game" data-g="${gi}" role="button" tabindex="0" title="Watch a simulated ${esc(G.away)} at ${esc(G.home)} game on the field">
      <div class="ws-vs"><span>${sw(C1)}<b>${esc(G.away)}</b></span><span class="muted small">at</span><span class="r"><b>${esc(G.home)}</b>${sw(C2)}</span></div>
      ${splitBar(1 - hw, `${G.away} wins ${pct(1 - hw, 1)} · ${G.home} wins ${pct(hw, 1)}`)}
      <div class="ws-nums"><span><b>${pct(1 - hw)}</b> · avg ${fmt1(A)}</span><span>avg ${fmt1(H)} · <b>${pct(hw)}</b></span></div>
      ${distSvg({ series: [{ name: G.away, color: C1, h: hs[gi][0], mean: A }, { name: G.home, color: C2, h: hs[gi][1], mean: H }], lo, hi, step, yMax, tick: 14, last: '+' })}
      <div class="ws-psub muted small">total ${fmt1(H + A)}${l ? ` · over/under ${l.total}` : ''} · ${weatherText(res, gi, true)}</div></div>`;
  }).join('')}</div>`;
}

/* ----------------------------------------------------------------- players */
function playersBlock(res, ctx, mode) {
  const { W, pts, N, teams, idxOf } = res;
  const starters = new Map();
  for (const x of teams) for (const pid of x.lineup) if (pid && idxOf.has(pid)) starters.set(pid, x.t);
  let list;
  if (mode === 'starters') list = [...starters.keys()];
  else if (mode === 'rostered') list = ctx.S.teams.flatMap((t) => t.players).filter((pid) => idxOf.has(pid) && W.players[idxOf.get(pid)].projPts >= 1);
  else list = W.players.filter((p) => p.pid && !p.generic && p.projPts >= 4).map((p) => p.pid);
  const rows = list.map((pid) => {
    const i = idxOf.get(pid), p = W.players[i], a = pts.subarray(i * N, (i + 1) * N), s = summarize(a);
    return { pid, p, owner: starters.get(pid) || ctx.ownerOf(pid), proj: p.projPts, ...s, gap: s.mean - p.projPts, boom: share(a, (v) => v >= 20), bust: share(a, (v) => v < 5),
      cv: res.inj.actCv[i], typ: typicalCv(res.volModel, p.pos, p.projPts), nudge: res.volModel?.players.get(pid) || null, sit: res.inj.sit[i], exit: res.inj.exit[i], status: res.inj.statusOf(pid) };
  });
  const max = Math.max(10, Math.ceil(Math.max(...rows.map((r) => r.p90), 0) / 5) * 5), L = (v) => `${Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1)}%`;
  const range = (r) => {
    const tip = `<div class="tip-title">${esc(r.p.name)}</div><div class="tip-row">Sleeper projection<b>${fmt1(r.proj)}</b></div><div class="tip-row">Sim average<b>${fmt1(r.mean)}</b></div><div class="tip-row">Middle half of outcomes<b>${fmt1(r.p25)}–${fmt1(r.p75)}</b></div><div class="tip-row">10th–90th percentile<b>${fmt1(r.p10)}–${fmt1(r.p90)}</b></div>`;
    return `<div class="ws-rng"><span class="n">${fmt1(r.p10)}</span><div class="t" data-tip="${esc(tip)}"><span class="b10" style="left:${L(r.p10)};width:${L(r.p90 - r.p10)}"></span><span class="b25" style="left:${L(r.p25)};width:${L(r.p75 - r.p25)}"></span><i class="pj" style="left:${L(r.proj)}"></i><i class="mn" style="left:${L(r.mean)}"></i></div><span class="n">${fmt1(r.p90)}</span></div>`;
  };
  const swing = (r) => {
    if (!r.cv) return '<span class="muted">–</span>';
    const n = r.nudge, tip = `<div class="tip-title">${esc(r.p.name)}</div><div class="tip-row">Swing in the simulation<b>${pct(r.cv)}</b></div>${r.typ ? `<div class="tip-row">Real ${r.p.pos}s scoring about ${Math.round(r.proj)}<b>${pct(r.typ)}</b></div>` : ''}${n ? `<div class="tip-row">Trait nudge (${n.n} games)<b>${n.mult.toFixed(2)}×</b></div>` : ''}<div class="tip-row">Backtest scale<b>${SPREAD_K.toFixed(2)}×</b></div>`;
    return `<span data-tip="${esc(tip)}"><b>${pct(r.cv)}</b>${n && Math.abs(n.mult - 1) >= 0.03 ? ` <span class="muted small">${n.mult > 1 ? 'wider' : 'narrower'}</span>` : ''}</span>`;
  };
  const avail = (r) => {
    const tag = r.status ? `<span class="tag ws-inj" title="Injury report">${esc(String(r.status).replace('Injured Reserve', 'IR'))}</span> ` : '';
    return `${tag}<span title="Chance he is inactive · chance he leaves the game early or is limited"><b class="${r.sit >= 0.1 ? '' : 'muted'}">${pct(r.sit)}</b> <span class="muted">· ${pct(r.exit)}</span></span>`;
  };
  const cols = [
    { key: 'name', label: 'Player', sort: (r) => r.p.name, render: (r) => (ctx.players[r.pid] ? playerCell(ctx.players[r.pid]) : `${esc(r.p.name)} ${posBadge(r.p.pos)}`) },
    { key: 'owner', label: 'Fantasy team', sort: (r) => r.owner?.name || 'zzz', render: (r) => (r.owner ? teamChip(r.owner, { size: 18 }) : '<span class="tag fa">Free agent</span>') },
    { key: 'proj', label: 'Sleeper', num: true, render: (r) => fmt1(r.proj) },
    { key: 'mean', label: 'Sim average', num: true, render: (r) => `<b>${fmt1(r.mean)}</b>` },
    { key: 'p90', label: 'Range of outcomes', sort: (r) => r.p90 - r.p10, render: range },
    { key: 'cv', label: 'Swing', num: true, render: swing },
    { key: 'sit', label: 'Sits · leaves early', num: true, sort: (r) => r.sit + r.exit / 100, render: avail },
    { key: 'boom', label: '20+ pts', num: true, render: (r) => pct(r.boom) },
    { key: 'bust', label: 'Under 5', num: true, render: (r) => pct(r.bust) },
  ];
  return sortableTable(cols, rows, { initial: { key: 'mean', dir: -1 } });
}

/* ------------------------------------------------------------ ask the sims */
function askOptions(res) {
  const { W, teams } = res;
  const t = teams.map((x) => `<option value="t:${x.rid}">${esc(x.t.name)}</option>`).join('');
  const p = W.players.map((x, i) => ({ x, i })).filter(({ x }) => x.pid && !x.generic && x.projPts >= 4).sort((a, b) => b.x.projPts - a.x.projPts)
    .map(({ x, i }) => `<option value="p:${i}">${esc(x.name)} (${x.pos}, ${x.team})</option>`).join('');
  return `<optgroup label="Fantasy teams">${t}</optgroup><optgroup label="Players">${p}</optgroup>`;
}
function oneDist(E, x, color) {
  const s = summarize(E.a), step = niceStep(s.hi - s.lo, 24), lo = Math.max(0, Math.floor(Math.min(s.lo, x) / step) * step), hi = Math.ceil(Math.max(s.hi, x) / step) * step + step;
  return `<div class="ws-panel"><div class="ws-vs"><span>${sw(color)}<b>${esc(E.name)}</b></span><span class="muted small">${fmt1(x)}+ in ${pct(share(E.a, (v) => v >= x), 1)}</span></div>${distSvg({ series: [{ name: E.name, color, arr: E.a, mean: s.mean, from: x }], lo, hi, step, H: 150 })}</div>`;
}
// Each dot is one simulated week: where A and B both landed.
function jointSvg(A, B, xa, xb) {
  const W = 360, H = 190, m = { l: 34, r: 8, t: 8, b: 30 }, sa = summarize(A.a), sb = summarize(B.a);
  const x0 = Math.min(sa.lo, xa), x1 = Math.max(sa.hi, xa), y0 = Math.min(sb.lo, xb), y1 = Math.max(sb.hi, xb);
  const X = (v) => m.l + ((Math.min(x1, Math.max(x0, v)) - x0) / (x1 - x0 || 1)) * (W - m.l - m.r), Y = (v) => H - m.b - ((Math.min(y1, Math.max(y0, v)) - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);
  const k = Math.max(1, Math.ceil(A.a.length / 800));
  let dots = '', hit = '';
  for (let i = 0; i < A.a.length; i += k) {
    const both = A.a[i] >= xa && B.a[i] >= xb, c = `<circle cx="${X(A.a[i]).toFixed(1)}" cy="${Y(B.a[i]).toFixed(1)}" r="${both ? 2.4 : 2}"/>`;
    if (both) hit += c; else dots += c;
  }
  const lab = (t, x, y, anchor, rot) => `<text class="axis" x="${x}" y="${y}" text-anchor="${anchor}" ${rot ? `transform="rotate(-90 ${x} ${y})"` : ''}>${esc(t)}</text>`;
  const short = (n) => (n.length > 22 ? `${n.slice(0, 21)}…` : n);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Each dot is one simulated week">
    <rect x="${X(xa).toFixed(1)}" y="${m.t}" width="${(W - m.r - X(xa)).toFixed(1)}" height="${(Y(xb) - m.t).toFixed(1)}" fill="var(--s1)" opacity=".08"/>
    <g fill="var(--text-3)" opacity=".5">${dots}</g><g fill="var(--s1)">${hit}</g>
    <line x1="${X(xa).toFixed(1)}" x2="${X(xa).toFixed(1)}" y1="${m.t}" y2="${H - m.b}" stroke="var(--text-2)" stroke-dasharray="4 3"/><line x1="${m.l}" x2="${W - m.r}" y1="${Y(xb).toFixed(1)}" y2="${Y(xb).toFixed(1)}" stroke="var(--text-2)" stroke-dasharray="4 3"/>
    <line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/><line class="grid" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${H - m.b}"/>
    ${lab(Math.round(x0), m.l, H - 16, 'start')}${lab(Math.round(x1), W - m.r, H - 16, 'end')}${lab(fmt1(xa), X(xa), H - 16, 'middle')}${lab(`${short(A.name)} →`, (W + m.l) / 2, H - 3, 'middle')}
    ${lab(Math.round(y0), m.l - 5, H - m.b, 'end')}${lab(Math.round(y1), m.l - 5, m.t + 9, 'end')}${lab(`${short(B.name)} →`, 11, (H - m.b + m.t) / 2, 'middle', true)}</svg>`;
}
function askAnswer(res, va, xa, vb, xb) {
  const get = (v) => {
    if (!v) return null;
    const [k, id] = v.split(':');
    if (k === 't') { const x = res.byRid.get(Number(id)); return x ? { name: x.t.name, a: x.score } : null; }
    const p = res.W.players[Number(id)]; return p ? { name: p.name, a: res.pts.subarray(Number(id) * res.N, (Number(id) + 1) * res.N) } : null;
  };
  const A = get(va), B = get(vb);
  if (!A) return '';
  const sA = summarize(A.a), pA = share(A.a, (v) => v >= xa);
  let out = `<p><b>${esc(A.name)}</b> scores <b>${fmt1(xa)}+</b> in <b>${pct(pA, 1)}</b> of simulations. Average ${fmt1(sA.mean)}, middle outcome ${fmt1(sA.p50)}, range ${fmt1(sA.p10)}–${fmt1(sA.p90)}.</p>`;
  let charts = oneDist(A, xa, C1);
  if (B && B.a !== A.a) {
    const pB = share(B.a, (v) => v >= xb), both = share(A.a, (v, i) => v >= xa && B.a[i] >= xb), beats = share(A.a, (v, i) => v > B.a[i]);
    let sw2 = 0, nw = 0; for (let i = 0; i < A.a.length; i++) if (A.a[i] >= xa) { sw2 += B.a[i]; nw++; }
    out += `<p><b>${esc(B.name)}</b> scores <b>${fmt1(xb)}+</b> in <b>${pct(pB, 1)}</b>. Both happen together in <b>${pct(both, 1)}</b> (it would be ${pct(pA * pB, 1)} if they were unrelated).</p>
      <p>${esc(A.name)} outscores ${esc(B.name)} in <b>${pct(beats, 1)}</b>. Their scores move together with a correlation of <b>${corr(A.a, B.a).toFixed(2)}</b>.${nw > 20 ? ` When ${esc(A.name)} hits ${fmt1(xa)}+, ${esc(B.name)} averages ${fmt1(sw2 / nw)} (normally ${fmt1(mean(B.a))}).` : ''}</p>`;
    charts += oneDist(B, xb, C2) + `<div class="ws-panel"><div class="ws-vs"><span>${sw(C1)}<b>Both hit</b></span><span class="muted small">${pct(both, 1)} of simulated weeks</span></div>${jointSvg(A, B, xa, xb)}</div>`;
  }
  return `${out}<div class="ws-panels ws-askcharts">${charts}</div><p class="foot muted">Shaded area: simulations at or above the line you set. Short dashes mark the average. In the dot chart each dot is one simulated week, and blue dots are weeks where both hit.</p>`;
}

/* ------------------------------------------------------------- calibration */
function calScatter(real) {
  const W = 460, H = 300, m = { l: 40, r: 14, t: 12, b: 38 };
  const hi = Math.ceil(Math.max(...real.map((p) => Math.max(p.sim, p.projPts)), 10) / 5) * 5 + 1, lo = 3;
  const X = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r), Y = (v) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);
  let grid = '';
  for (let t = 5; t < hi; t += 5) grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${t}</text><text class="axis" x="${X(t)}" y="${H - 20}" text-anchor="middle">${t}</text>`;
  const marks = real.map((p) => `<g data-tip="${esc(`<div class="tip-title">${esc(p.name)} · ${p.pos} ${p.team}</div><div class="tip-row">Sleeper<b>${fmt1(p.projPts)}</b></div><div class="tip-row">Sim average<b>${fmt1(p.sim)}</b></div>`)}"><circle cx="${X(p.projPts).toFixed(1)}" cy="${Y(p.sim).toFixed(1)}" r="9" fill="transparent"/><circle cx="${X(p.projPts).toFixed(1)}" cy="${Y(p.sim).toFixed(1)}" r="4" fill="${POS_COLOR[p.pos]}" stroke="var(--bg)" stroke-width="1.5"/></g>`).join('');
  return `<div class="legend">${Object.entries(POS_COLOR).map(([k, c]) => `<span><i style="background:${c};height:8px;width:8px;border-radius:50%"></i>${k}</span>`).join('')}</div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Simulated average against Sleeper projection for each player">${grid}<line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--text-3)" stroke-dasharray="4 4"/><text class="axis" x="${X(hi) - 4}" y="${Y(hi) + 16}" text-anchor="end">exact match</text>
    <text class="axis" x="${(W + m.l) / 2}" y="${H - 4}" text-anchor="middle">Sleeper projection</text><text class="axis" transform="translate(11 ${(H - m.b + m.t) / 2}) rotate(-90)" text-anchor="middle">Simulated average</text>${marks}</svg>`;
}
// Two values on one small track: ring = reference, dot = simulation, optional diamond = what actually happened.
const dumbbell = (lo, hi, ref, sim, { zero = null, actual = null, tip = '' } = {}) => {
  const L = (v) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100)).toFixed(1)}%`;
  const a = Math.min(ref ?? sim, sim), b = Math.max(ref ?? sim, sim);
  return `<div class="ws-db" data-tip="${esc(tip)}">${zero != null ? `<i class="z" style="left:${L(zero)}"></i>` : ''}<span class="ln" style="left:${L(a)};width:calc(${L(b)} - ${L(a)})"></span>${actual != null ? `<i class="ac" style="left:${L(actual)}"></i>` : ''}${ref != null ? `<i class="ring" style="left:${L(ref)}"></i>` : ''}<i class="dot" style="left:${L(sim)}"></i></div>`;
};
const KEY = '<span class="ws-key"><i class="dot"></i>simulation <i class="ring"></i>';

// What the simulation is built to match: Sleeper's averages and how real players move together.
function tunedBlock(res) {
  const { posCal, corrs, targets, mae, real } = res;
  const worst = real.filter((p) => p.sit < 0.6 && !p.short).sort((a, b) => Math.abs(b.sim - b.projPts) - Math.abs(a.sim - a.projPts)).slice(0, 4);
  const label = (c) => (c.opp ? `${c.a} vs opposing ${c.b}` : `${c.a} with ${c.b}`);
  return `<div class="grid-2">
    <div class="card"><div class="card-head"><h2>Averages against Sleeper</h2><span class="muted">players projected for 5+ points, in simulations where his NFL team is at full strength</span></div>
      ${calScatter(real.filter((p) => p.sit < 0.6 && !p.short))}
      <div class="table-wrap"><table class="data"><thead><tr><th>Pos</th><th class="num" title="Players projected for 5+ points">N</th><th class="num">Sleeper</th><th class="num">Sim</th><th class="num" title="Average gap per player">Gap</th><th class="num" title="Standard deviation as a share of the average, for starters, in the simulation">Swing</th><th class="num" title="Real players at the same position and scoring level, 2023–2026, in games at their usual workload. The simulation is wider because it also includes early exits, absent teammates and the projection itself being off. The season backtest below is the real test of width.">Real, usual role</th></tr></thead>
      <tbody>${posCal.map((r) => `<tr><td>${posBadge(r.pos)}</td><td class="num">${r.n}</td><td class="num">${fmt1(r.proj)}</td><td class="num">${fmt1(r.sim)}</td><td class="num">±${r.mae.toFixed(2)}</td><td class="num">${r.cv ? pct(r.cv) : '–'}</td><td class="num muted">${r.cvT ? pct(r.cvT) : '–'}</td></tr>`).join('')}</tbody></table></div>
      <p class="foot muted">Each dot is a player. With his team at full strength, a player's sim average is within ±${mae.toFixed(2)} points of Sleeper. Biggest gaps: ${worst.map((p) => `${esc(p.name)} ${fmt1(p.projPts)} → ${fmt1(p.sim)}`).join(' · ')}. Gaps come from Sleeper's quarterback and receiver projections not adding up to each other, and from weather. The Players table shows averages across all simulations, which run lower for a player who might sit and higher for teammates who would pick up his work.${res.shortTeams?.length ? ` Left out here: ${res.shortTeams.join(', ')}, where a projected player is listed as out.` : ''}</p></div>
    <div class="card"><div class="card-head"><h2>How players move together</h2><span class="muted">${KEY}real games</span></span></div>
      <div class="table-wrap"><table class="data ws-cal"><thead><tr><th>Pair</th><th class="ws-gcol">Correlation, −0.2 to +0.5</th><th class="num">Simulation</th><th class="num" title="Measured across ${targets?.n_games?.toLocaleString() || 'past'} real NFL team-games in the Model snapshot">Real games</th></tr></thead>
      <tbody>${corrs.map((c) => `<tr><td>${label(c)}</td><td class="ws-gcol">${c.sim == null ? '' : dumbbell(-0.2, 0.5, c.emp, c.sim, { zero: 0, tip: `${label(c)}: simulation ${signed(c.sim, 2)}${c.emp != null ? ` · real games ${signed(c.emp, 2)}` : ''}` })}</td><td class="num"><b>${c.sim == null ? '–' : signed(c.sim, 2)}</b></td><td class="num muted">${c.emp == null ? '–' : signed(c.emp, 2)}</td></tr>`).join('')}</tbody></table></div>
      <p class="foot muted">QB1, WR1 and so on are ranked by projection within each NFL team. Nothing here is forced: a quarterback and his receiver rise together because every completion counts for both.</p></div>
  </div>`;
}

// Game totals and spreads next to the betting lines and the teams' own scoring history. Each team's
// scoring is pulled part of the way toward both (js/gamepriors.js).
function linesBlock(res) {
  const lf = res.lineFit;
  const lined = res.W.games.map((G, gi) => ({ G, gi, l: res.gameLines[gi] })).filter((x) => x.l);
  if (!lined.length) return '<div class="card"><div class="card-head"><h2>Game totals against the over/under</h2></div><p class="muted">No betting lines are posted for these games yet.</p></div>';
  const vals = lined.flatMap((x) => [x.l.total, x.l.simTotal, ...(x.l.actualTotal != null ? [x.l.actualTotal] : [])]);
  const tLo = Math.floor(Math.min(...vals) / 5) * 5 - 2, tHi = Math.ceil(Math.max(...vals) / 5) * 5 + 2, hasAct = lined.some((x) => x.l.actualTotal != null);
  return `<div class="card"><div class="card-head"><h2>Scoring level: betting lines and team history</h2><span class="muted">${KEY}over/under${hasAct ? ' <i class="ac"></i>final score' : ''}</span></span></div>
    <div class="table-wrap"><table class="data ws-cal"><thead><tr><th>Game</th><th class="ws-gcol">Total points, ${tLo}–${tHi}</th><th class="num">Over/under</th><th class="num" title="Total the two teams' own scoring records point to: points scored and allowed this season and last, adjusted for opponents">Team history</th><th class="num">Simulation</th>${hasAct ? '<th class="num">Final</th>' : ''}<th class="num" title="Sportsbook spread for the home team">Spread</th><th class="num">Sim spread</th>${hasAct ? '<th class="num">Final result</th>' : ''}</tr></thead><tbody>
    ${lined.map(({ G, l }) => `<tr><td><b>${esc(G.away)}</b> <span class="muted">at</span> <b>${esc(G.home)}</b></td><td class="ws-gcol">${dumbbell(tLo, tHi, l.total, l.simTotal, { actual: l.actualTotal, tip: `Over/under ${l.total} · simulation ${fmt1(l.simTotal)}${l.actualTotal != null ? ` · final ${l.actualTotal}` : ''}` })}</td><td class="num muted">${l.total}</td><td class="num muted">${l.histTotal != null ? fmt1(l.histTotal) : '–'}</td><td class="num"><b>${fmt1(l.simTotal)}</b></td>${hasAct ? `<td class="num">${l.actualTotal ?? '–'}</td>` : ''}<td class="num muted">${G.home} ${signed(l.spread, 1)}</td><td class="num">${G.home} ${signed(l.simSpread, 1)}</td>${hasAct ? `<td class="num">${l.actualSpread == null ? '–' : l.actualSpread === 0 ? 'Tie' : `${l.actualSpread < 0 ? G.home : G.away} by ${Math.abs(l.actualSpread)}`}</td>` : ''}</tr>`).join('')}</tbody></table></div>
    <p class="foot muted">Each team's scoring starts from the week's projections and is pulled ${pct(W_LINE)} of the way toward the betting line and ${pct(W_HIST)} toward its own scoring record (${pct(W_HIST_ALONE)} toward the record when no line is posted), so the two columns are no longer independent. Across ${lf.n} games the simulation averages ${fmt1(lf.sim)} total points against an average over/under of ${fmt1(lf.vegas)}; a typical game differs by ${lf.gap.toFixed(1)} points on the total and ${lf.spreadGap.toFixed(1)} on the spread, and the simulation has the same favourite in ${pct(lf.sameFav)} of games. Lines: ${esc(lf.src)}.</p></div>`;
}

// Scatter with an "exact match" diagonal.
function diagScatter(points, { lo = 0, hi, xLabel, yLabel, W = 300, H = 230 }) {
  const m = { l: 38, r: 10, t: 10, b: 36 }, X = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r), Y = (v) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);
  const ts = niceStep(hi - lo, 5, [1, 2, 5, 10, 20, 25, 50, 100, 200]);
  let grid = '';
  for (let t = Math.ceil(lo / ts) * ts; t <= hi; t += ts) grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}"/><text class="axis" x="${m.l - 5}" y="${(Y(t) + 4).toFixed(1)}" text-anchor="end">${t}</text><text class="axis" x="${X(t).toFixed(1)}" y="${H - 20}" text-anchor="middle">${t}</text>`;
  const cl = (v) => Math.min(hi, Math.max(lo, v));
  const marks = points.map((p) => `<g data-tip="${esc(p.tip)}"><circle cx="${X(cl(p.x)).toFixed(1)}" cy="${Y(cl(p.y)).toFixed(1)}" r="8" fill="transparent"/><circle cx="${X(cl(p.x)).toFixed(1)}" cy="${Y(cl(p.y)).toFixed(1)}" r="3.5" fill="${p.color}" stroke="var(--bg)" stroke-width="1.2"/></g>`).join('');
  return `<svg class="chart ws-sc" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(yLabel)} against ${esc(xLabel)}">${grid}<line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--text-3)" stroke-dasharray="4 4"/>
    <text class="axis" x="${(W + m.l) / 2}" y="${H - 4}" text-anchor="middle">${esc(xLabel)}</text><text class="axis" transform="translate(10 ${(H - m.b + m.t) / 2}) rotate(-90)" text-anchor="middle">${esc(yLabel)}</text>${marks}</svg>`;
}
const posLegend = () => `<div class="legend">${Object.entries(POS_COLOR).map(([k, c]) => `<span><i style="background:${c};height:8px;width:8px;border-radius:50%"></i>${k}</span>`).join('')}</div>`;

// Player prop lines next to the simulated distributions. They are the main target for the players who have them (js/propcal.js).
function propsBlock(res) {
  const { props, propFit: pf, backtest } = res;
  if (!props?.length) return `<div class="card"><div class="card-head"><h2>Player props</h2></div><p class="muted">No player prop lines are posted for Week ${res.w} yet. They usually appear a few days before kickoff.</p></div>`;
  const tip = (r) => `<div class="tip-title">${esc(r.name)} · ${r.pos} ${r.team}</div><div class="tip-row">${esc(r.label)} line<b>${r.line}</b></div><div class="tip-row">Sim middle outcome<b>${r.med}</b></div><div class="tip-row">Sim chance of going over<b>${pct(r.pOver)}</b></div><div class="tip-row">Sleeper projection<b>${fmt1(r.proj)}</b></div>${r.actual != null ? `<div class="tip-row">Actual<b>${r.actual}</b></div>` : ''}`;
  const panels = ['pass_yd', 'rush_yd', 'rec_yd', 'rec'].map((mk) => {
    const rs = props.filter((r) => r.market === mk); if (rs.length < 3) return '';
    const hi = Math.ceil(Math.max(...rs.map((r) => Math.max(r.line, r.med))) * 1.08), m = pf.markets.find((x) => x.market === mk);
    return `<div class="ws-panel"><div class="ws-vs"><span><b>${esc(rs[0].label)}</b></span><span class="muted small">${rs.length} lines · sim ${signed(m.bias, 1)} vs line</span></div>${diagScatter(rs.map((r) => ({ x: r.line, y: r.med, color: POS_COLOR[r.pos], tip: tip(r) })), { hi, xLabel: 'Prop line', yLabel: 'Sim middle outcome' })}</div>`;
  }).join('');
  const rows = pf.markets.slice().sort((a, b) => b.n - a.n).map((m) => `<tr><td>${esc(m.label)}</td><td class="num">${m.n}</td><td class="num muted">${fmt1(m.line)}</td><td class="num"><b>${fmt1(m.med)}</b></td><td class="num">${signed(m.bias, 2)}</td><td class="num">±${m.mae.toFixed(2)}</td><td class="num">${pct(m.pOver)}</td><td class="num">${pct(m.near)}</td>${backtest ? `<td class="num">${m.wentOver == null ? '–' : pct(m.wentOver)}</td>` : ''}</tr>`).join('');
  const lean = props.filter((r) => MEDIAN_MARKETS.includes(r.market)).sort((a, b) => Math.abs(b.pOver - 0.5) - Math.abs(a.pOver - 0.5)).slice(0, 12);
  const result = (r) => (r.actual == null ? '–' : r.actual === r.line ? `${r.actual} push` : `${r.actual} <span class="${(r.actual > r.line) === (r.pOver > 0.5) ? 'ok' : 'bad'}">${(r.actual > r.line) === (r.pOver > 0.5) ? 'sim right' : 'line right'}</span>`);
  return `<div class="card"><div class="card-head"><h2>Player props</h2><span class="muted">${props.length} lines from DraftKings via ESPN · the main target for the players who have one${res.propN ? ` (${res.propN} players this week)` : ''}</span></div>
    ${posLegend()}<div class="ws-panels ws-propcharts">${panels}</div>
    <p class="foot muted">Each dot is one posted line. A sportsbook sets the line near the middle of what it expects, so dots on the dashed diagonal mean the simulation's middle outcome agrees with the market. Each player's numbers are pulled ${pct(PROP_W)} of the way toward his lines, so the dots should hug the diagonal.</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>Market</th><th class="num">Lines</th><th class="num">Avg line</th><th class="num" title="Average of the simulation's middle outcome">Sim middle</th><th class="num" title="Sim middle minus line, on average">Lean</th><th class="num" title="Typical gap between sim middle and the line">Typical gap</th><th class="num" title="Average simulated chance of going over. Near 50% means no systematic lean.">Sim over %</th><th class="num" title="Share of lines where the simulation has the over between 40% and 60%">Within 40–60%</th>${backtest ? '<th class="num" title="How often the line actually went over">Went over</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="foot muted">On yardage and volume lines the simulation has the over at ${pct(pf.pOver)} on average, and between 40% and 60% on ${pct(pf.near)} of them.${backtest && pf.leans ? ` This week it leaned 58%+ one way on ${pf.leans} lines and was on the right side of ${pct(pf.leanRight)} of them.` : ''} Touchdown and interception lines sit at 0.5 or 1.5 with uneven prices, so "over 50%" is not the right yardstick for them.</p>
    <h3 class="ws-sub">Biggest disagreements with the market</h3>
    <div class="table-wrap"><table class="data"><thead><tr><th>Player</th><th>Market</th><th class="num">Line</th><th class="num">Sleeper</th><th class="num">Sim middle</th><th>Sim says</th>${backtest ? '<th class="num">Result</th>' : ''}</tr></thead><tbody>
    ${lean.map((r) => `<tr><td>${esc(r.name)} ${posBadge(r.pos)} <span class="muted small">${r.team}</span></td><td>${esc(r.label)}</td><td class="num muted">${r.line}</td><td class="num muted">${fmt1(r.proj)}</td><td class="num"><b>${r.med}</b></td><td class="prob">${probBar(r.pOver, r.pOver >= 0.5 ? C1 : C2)} ${r.pOver >= 0.5 ? 'over' : 'under'} <b>${pct(r.pOver >= 0.5 ? r.pOver : 1 - r.pOver)}</b></td>${backtest ? `<td class="num">${result(r)}</td>` : ''}</tr>`).join('')}</tbody></table></div>
    <p class="foot muted">When the simulation and the line disagree, the usual reason is that Sleeper's projection differs from the market's, not that one of them knows the spread better. Over the season the line has been right more often than these leans suggest (see the backtest below).</p></div>`;
}

// Injuries: who might sit, who steps in, and what it does to each fantasy team.
function injuryBlock(res, ctx) {
  const name = (pid) => (ctx.players[pid] ? playerCell(ctx.players[pid]) : esc(pid));
  const rows = [...res.teams].sort((a, b) => b.inj.anySit - a.inj.anySit).map((x) => {
    const top = x.inj.risks.filter((r) => r.sit >= 0.08).slice(0, 3);
    const list = top.length ? top.map((r) => `<div class="ws-risk">${name(r.pid)}<span class="tag ws-inj">${esc(String(r.status || 'risk').replace('Injured Reserve', 'IR'))}</span><span><b>${pct(r.sit)}</b> to sit</span><span class="muted small">${r.sub ? `then ${esc(ctx.players[r.sub.pid]?.name || '')} (${fmt1(r.sub.pts)} vs ${fmt1(r.proj)})` : 'no one on the bench fits the slot'}</span></div>`).join('') : '<span class="muted">No starter carries an injury tag</span>';
    return `<tr><td>${teamChip(x.t, { size: 20 })}</td><td class="prob">${probBar(x.inj.anySit, C2)} <b>${pct(x.inj.anySit)}</b></td><td class="num">${pct(x.inj.anyExit)}</td><td class="num">${x.inj.subs.toFixed(2)}</td><td>${list}</td></tr>`;
  }).join('');
  const a = AVAIL, r = P.PARAMS.exit;
  return `<div class="card"><div class="card-head"><h2>Injuries</h2><span class="muted">${res.backtest ? 'past week: only in-game injuries are simulated' : res.ahead ? `${res.ahead} week${res.ahead > 1 ? 's' : ''} ahead: today's injuries plus new ones that could happen by then` : 'this week\'s injury report, plus players leaving mid-game'}</span></div>
    <div class="table-wrap"><table class="data ws-injt"><thead><tr><th>Fantasy team</th><th title="Chance at least one starter is inactive">A starter sits</th><th class="num" title="Chance at least one starter leaves a game early or is limited">One leaves early</th><th class="num" title="Average number of bench players swapped in per simulated week">Swaps</th><th>Starters most at risk, and who steps in</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="foot muted">Before kickoff: a Questionable player sits in 25% of simulations and a Doubtful one in 90%; everyone else has a 1.5% chance of a late scratch. His NFL teammates absorb his targets and carries, a backup quarterback (less accurate, more interceptions) replaces an inactive starter, and his fantasy manager swaps in the best bench player who fits the slot. During the game: each player has a ${pct(r.QB)}–${pct(r.WR)} chance of leaving early or being limited (measured from 2023–2026 snap counts), which cannot be swapped out. For later weeks, a healthy regular misses any given game about ${pct(a.TE.miss)}–${pct(a.WR.miss)} of the time and stays out the following week more than half the time.</p></div>`;
}

// Season backtest written by tools/evals.mjs: every finished week replayed and scored against what happened.
function barsSvg(vals, { ref, labels, W = 300, H = 150, fmt = (v) => `${(v * 100).toFixed(1)}%` }) {
  const m = { l: 8, r: 8, t: 12, b: 24 }, top = Math.max(ref * 1.6, ...vals), bw = (W - m.l - m.r) / vals.length, Y = (v) => H - m.b - (v / top) * (H - m.t - m.b);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of real results in each tenth of the simulated range">${vals.map((v, i) => `<rect x="${(m.l + i * bw + 1).toFixed(1)}" y="${Y(v).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(H - m.b - Y(v)).toFixed(1)}" rx="3" fill="var(--s1)" data-tip="${esc(`<div class="tip-title">${labels[i]}</div>${fmt(v)} of real results (${fmt(ref)} if perfect)`)}"/>`).join('')}
    <line x1="${m.l}" x2="${W - m.r}" y1="${Y(ref).toFixed(1)}" y2="${Y(ref).toFixed(1)}" stroke="var(--text-2)" stroke-dasharray="4 3"/><text class="axis" x="${W - m.r}" y="${(Y(ref) - 4).toFixed(1)}" text-anchor="end">perfect: ${fmt(ref)}</text>
    <line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/><text class="axis" x="${m.l}" y="${H - 7}">lowest tenth of sims</text><text class="axis" x="${W - m.r}" y="${H - 7}" text-anchor="end">highest tenth</text></svg>`;
}
// One bar per week: how much closer the simulation's average was to real scores than Sleeper's projection.
// Above the zero line the simulation was closer, below it Sleeper was.
function gainBarsSvg(weeks, { W = 300, H = 150 } = {}) {
  const m = { l: 34, r: 8, t: 12, b: 24 }, v = weeks.map((x) => x.sleeper - x.sim), hi = Math.max(0.1, ...v) * 1.12, lo = Math.min(0, ...v) * 1.12 - 0.02;
  const bw = (W - m.l - m.r) / weeks.length, Y = (x) => m.t + ((hi - x) / (hi - lo)) * (H - m.t - m.b), step = hi > 0.24 ? 0.1 : 0.05;
  let grid = '';
  for (let t = step; t < hi; t += step) grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}"/><text class="axis" x="${m.l - 5}" y="${(Y(t) + 4).toFixed(1)}" text-anchor="end">+${t.toFixed(2)}</text>`;
  const bars = weeks.map((x, i) => { const d = v[i], y0 = Y(0), y1 = Y(d), cx = m.l + i * bw + bw / 2;
    return `<g data-tip="${esc(`<div class="tip-title">Week ${x.w}</div><div class="tip-row">Sleeper's average miss<b>${x.sleeper.toFixed(2)}</b></div><div class="tip-row">Simulation's average miss<b>${x.sim.toFixed(2)}</b></div><div class="tip-row">Simulation closer on<b>${pct(x.closer)}</b></div><div class="tip-row">Player-games<b>${x.n}</b></div>`)}"><rect x="${(m.l + i * bw).toFixed(1)}" y="${m.t}" width="${bw.toFixed(1)}" height="${H - m.t - m.b}" fill="transparent"/><rect x="${(m.l + i * bw + 1).toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(1, Math.abs(y1 - y0)).toFixed(1)}" rx="${Math.min(3, Math.abs(y1 - y0) / 2).toFixed(1)}" fill="var(--s1)"/>${weeks.length <= 14 || x.w % 2 === 1 ? `<text class="axis" x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle">${x.w}</text>` : ''}</g>`; }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="How much closer the simulation was than Sleeper's projection, by week">${grid}${bars}<line x1="${m.l}" x2="${W - m.r}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="var(--text-2)"/><text class="axis" x="${m.l - 5}" y="${(Y(0) + 4).toFixed(1)}" text-anchor="end">0</text></svg>`;
}
function vsSleeperBlock(vs) {
  if (!vs?.starters) return '';
  const row = (label, x) => (x ? `<tr><td>${label}</td><td class="num">${x.n.toLocaleString()}</td><td class="num">${x.sleeper.toFixed(2)}</td><td class="num"><b>${x.sim.toFixed(2)}</b></td><td class="num">${x.simMed.toFixed(2)}</td><td class="num">${pct(x.closer, 1)}</td><td class="num">${signed(x.biasSleeper, 2)}</td><td class="num">${signed(x.biasSim, 2)}</td></tr>` : '');
  const st = vs.starters, wins = vs.weeks.filter((x) => x.sleeper - x.sim > 0.005).length, losses = vs.weeks.filter((x) => x.sim - x.sleeper > 0.005).length, gain = st.sleeper - st.sim;
  return `<div class="grid-2">
      <div><h3 class="ws-sub">Sleeper's projection against the simulation, as a single guess at the real score</h3><div class="table-wrap"><table class="data"><thead><tr><th>Group</th><th class="num">Player-games</th><th class="num" title="Average distance between Sleeper's projection and the real score, in fantasy points">Sleeper miss</th><th class="num" title="Average distance between the simulation's average and the real score">Sim miss</th><th class="num" title="The same, using the simulation's middle outcome instead of its average">Sim middle</th><th class="num" title="Share of player-games where the simulation's average was the closer of the two">Sim closer</th><th class="num" title="Real score minus Sleeper's projection, on average">Sleeper bias</th><th class="num" title="Real score minus the simulation's average">Sim bias</th></tr></thead><tbody>
        ${row('Projected 5+ points', st)}${['QB', 'RB', 'WR', 'TE'].map((k) => row(posBadge(k), vs.pos[k])).join('')}${row('Projected under 5', vs.bench)}${row('Everyone projected', vs.all)}</tbody></table></div>
        <p class="foot muted">Each finished week is rerun knowing only what was known before kickoff, and both numbers are compared with what the player really scored. Misses are in fantasy points, lower is better. The simulation's average missed by ${gain >= 0 ? `${gain.toFixed(2)} less than` : `${(-gain).toFixed(2)} more than`} Sleeper's projection (${pct(Math.abs(gain) / st.sleeper, 1)}), with an uncertainty of about ±${(2 * st.se).toFixed(2)}. It starts from Sleeper's projection, so a small gap is expected. Position rows count players projected for 5+ points; players who did not play are left out.</p></div>
      <div><h3 class="ws-sub">How much closer the simulation was, week by week</h3>${gainBarsSvg(vs.weeks)}
        <p class="foot muted">Sleeper's average miss minus the simulation's, players projected for 5+ points. Bars above zero are weeks the simulation was closer: ${wins} of ${vs.weeks.length}${losses ? `, with Sleeper closer in ${losses}` : ''}. One week is about ${Math.round(st.n / vs.weeks.length)} player-games, so single weeks are noisy.</p></div>
    </div>`;
}
// Fantasy lineups that were really started, and how often booms and busts happened against how often they were simulated.
function fantasyBlock(bt) {
  const f = bt.fantasy, t = bt.tails;
  if (!f?.joint && !t) return '';
  const j = f?.joint, m = f?.matchups, k = bt.corr;
  const row = (label, v, ref, note = '') => `<tr><td>${label}</td><td class="num"><b>${v}</b></td><td class="num">${ref}</td><td class="muted small">${note}</td></tr>`;
  const left = j ? `<div><h3 class="ws-sub">The league's real lineups, added up simulation by simulation</h3><div class="table-wrap"><table class="data"><thead><tr><th>Measure</th><th class="num">Simulation</th><th class="num">Target</th><th></th></tr></thead><tbody>
        ${row('Team total inside the 80% range', pct(j.in80, 1), '80%', `${f.teams} lineups`)}${row('Team total inside the 50% range', pct(j.in50, 1), '50%')}
        ${row('Typical miss, in simulated spreads', j.z.toFixed(2), '1.00', 'below 1 means the ranges are too wide')}${row('Average miss on a team total', `${fmt1(j.miss)} pts`, `${fmt1(f.sleeperMiss)} pts`, "target: adding up Sleeper's projections")}
        ${m ? `${row('Matchup winner · Brier score', m.brier.toFixed(3), '0.250', `coin flip · ${m.n} matchups · lower is better`)}${row('Favourite won', pct(m.picked), pct(m.pickedSleeper), "target: Sleeper's favourite")}${row('Margin miss, in simulated spreads', m.zMargin.toFixed(2), '1.00')}` : ''}
        ${k ? row('Player links, gap to real games', k.rms.toFixed(3), '0', 'average distance between simulated and real correlations') : ''}</tbody></table></div>
        <p class="foot muted">Each fantasy team's real starters are summed inside every simulation, so players in the same NFL game rise and fall together, and the total is compared with what the lineup really scored. Shuffling the players apart changes these numbers very little${f.ind ? ` (80% range: ${pct(f.ind.in80, 1)})` : ''}: lineups rarely stack enough for the links to matter much.</p></div>` : '';
  const tr = (label, x) => (x ? `<tr><td>${label}</td>${['bust', 'boom', 'big', 'zero'].map((q) => `<td class="num"><b>${pct(x[q].sim, 1)}</b> <span class="muted">/ ${pct(x[q].real, 1)}</span></td>`).join('')}</tr>` : '');
  const right = t ? `<div><h3 class="ws-sub">Booms and busts: simulated against real</h3><div class="table-wrap"><table class="data"><thead><tr><th>Group</th><th class="num" title="35% of the projection or less">Bust</th><th class="num" title="Double the projection or more">Boom</th><th class="num" title="25 fantasy points or more">25+ pts</th><th class="num" title="1 point or less">≤1 pt</th></tr></thead><tbody>
        ${tr('Everyone', t.all)}${['QB', 'RB', 'WR', 'TE'].map((q) => tr(posBadge(q), t.pos[q])).join('')}</tbody></table></div>
        <p class="foot muted">Each cell is simulated / real: how often the simulation said it would happen against how often it did, for the ${t.all.n.toLocaleString()} player-games projected for 5+ points. A bust is 35% of the projection or less and a boom is double it or more. Real scores landed above the simulated 98th percentile ${pct(t.far.above98, 1)} of the time (2% is right).</p></div>` : '';
  return `<div class="grid-2">${left}${right}</div>`;
}
function reliabilitySvg(bins, { W = 300, H = 150 } = {}) {
  const m = { l: 34, r: 10, t: 10, b: 34 }, lo = 0.15, hi = 0.85, X = (v) => m.l + ((v - lo) / (hi - lo)) * (W - m.l - m.r), Y = (v) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);
  const pts = bins.filter((b) => b.n >= 20 && b.sim != null);
  let grid = '';
  for (const t of [0.2, 0.4, 0.5, 0.6, 0.8]) grid += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 5}" y="${Y(t) + 4}" text-anchor="end">${t * 100}%</text><text class="axis" x="${X(t)}" y="${H - 19}" text-anchor="middle">${t * 100}%</text>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Simulated chance of the over against how often the over hit">${grid}<line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--text-3)" stroke-dasharray="4 4"/>
    <path d="M${pts.map((b) => `${X(b.sim).toFixed(1)},${Y(b.actual).toFixed(1)}`).join('L')}" fill="none" stroke="var(--s1)" stroke-width="2"/>${pts.map((b) => `<g data-tip="${esc(`<div class="tip-title">Sim had the over at ${pct(b.sim)}</div>It hit ${pct(b.actual)} of the time (${b.n.toLocaleString()} lines)`)}"><circle cx="${X(b.sim).toFixed(1)}" cy="${Y(b.actual).toFixed(1)}" r="9" fill="transparent"/><circle cx="${X(b.sim).toFixed(1)}" cy="${Y(b.actual).toFixed(1)}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/></g>`).join('')}
    <text class="axis" x="${(W + m.l) / 2}" y="${H - 4}" text-anchor="middle">Sim chance of the over</text></svg>`;
}
function backtestBlock(bt) {
  const P0 = bt.players.site || bt.players.model, plain = bt.players.plain, pr = bt.props, g = bt.games, wn = bt.winners, ptg = bt.perTeamGame, real = bt.perTeamGameReal || {};
  const callRow = (label, k, note = '') => `<tr><td>${label}</td><td class="num"><b>${ptg[k].toFixed(2)}</b></td><td class="num">${real[k] != null ? real[k].toFixed(2) : '<span class="muted">–</span>'}</td><td class="muted small">${note}</td></tr>`;
  const grp = (label, x, y) => `<tr><td>${label}</td><td class="num">${x.n.toLocaleString()}</td><td class="num"><b>${pct(x.in80, 1)}</b></td><td class="num"><b>${pct(x.in50, 1)}</b></td><td class="num">${pct(x.below10, 1)}</td><td class="num">${pct(x.above90, 1)}</td><td class="num">${signed(x.bias, 2)}</td>${y ? `<td class="num muted">${pct(y.in80, 1)}</td>` : '<td></td>'}</tr>`;
  const tens = ['Lowest tenth', '2nd tenth', '3rd tenth', '4th tenth', '5th tenth', '6th tenth', '7th tenth', '8th tenth', '9th tenth', 'Highest tenth'];
  return `<div class="card"><div class="card-head"><h2>Season backtest</h2><span class="muted">Weeks ${bt.from}–${bt.to} replayed knowing only what was known before kickoff · run ${new Date(bt.at).toLocaleDateString()}</span></div>
    <div class="tiles">
      <div class="tile"><div class="tile-k">Inside the 80% range</div><div class="tile-v">${pct(P0.all.in80, 1)}</div><div class="tile-s">of ${P0.all.n.toLocaleString()} real player scores (80% is perfect)</div></div>
      <div class="tile"><div class="tile-k">Inside the 50% range</div><div class="tile-v">${pct(P0.all.in50, 1)}</div><div class="tile-s">50% is perfect</div></div>
      <div class="tile"><div class="tile-k">Prop lines</div><div class="tile-v">${pr.n.toLocaleString()}</div><div class="tile-s">sim over ${pct(pr.pOver, 1)} on average · overs actually hit ${pct(pr.lineOverRate, 1)}</div></div>
      ${bt.vsSleeper?.starters ? `<div class="tile"><div class="tile-k">Average miss · sim against Sleeper</div><div class="tile-v">${bt.vsSleeper.starters.sim.toFixed(2)}</div><div class="tile-s">Sleeper's projection ${bt.vsSleeper.starters.sleeper.toFixed(2)} · fantasy points, lower is better · sim closer on ${pct(bt.vsSleeper.starters.closer)}</div></div>` : ''}
      ${wn ? `<div class="tile"><div class="tile-k">Game winners · Brier score</div><div class="tile-v">${wn.brier.toFixed(3)}</div><div class="tile-s">betting line ${wn.brierLine.toFixed(3)} · coin flip 0.250 · ${wn.n} real games (lower is better)</div></div>` : ''}
      ${g ? `<div class="tile"><div class="tile-k">Game totals</div><div class="tile-v">${signed(g.simTotal - g.lineTotal, 1)} pts</div><div class="tile-s">sim ${fmt1(g.simTotal)} · lines ${fmt1(g.lineTotal)} · actual ${fmt1(g.actTotal)} over ${g.n} games</div></div>` : ''}
    </div>
    ${vsSleeperBlock(bt.vsSleeper)}
    ${fantasyBlock(bt)}
    <div class="grid-2">
      <div><h3 class="ws-sub">Where real scores landed in the simulated range</h3>${barsSvg(P0.pitHist, { ref: 0.1, labels: tens })}
        <p class="foot muted">If the ranges are the right width, real scores land in each tenth of the simulations equally often. Too many in the outer bars would mean the ranges are too narrow.</p></div>
      <div><h3 class="ws-sub">When the sim disagreed with a prop line</h3>${reliabilitySvg(pr.reliability)}
        <p class="foot muted">Dots on the diagonal would mean the simulation's over chances are exactly right. The flatter line shows the market is usually closer: when the sim says 70% over, it hits about ${pct(pr.reliability[pr.reliability.length - 1]?.actual ?? 0.5)}. Leans of 58%+ were right ${pct(pr.leanRight, 1)} of the time (${pr.leans.toLocaleString()} lines).</p></div>
    </div>
    ${wn ? `<div class="grid-2">
      <div><h3 class="ws-sub">Who won, against the simulated chance</h3>${reliabilitySvg(wn.reliability)}
        <p class="foot muted">Each game's simulated home-win chance against who actually won. The Brier score is the average squared miss: 0 is perfect, 0.250 is a coin flip, and the betting line scored ${wn.brierLine.toFixed(3)} on the same ${wn.nLine} games${wn.brierHist != null ? `, the teams' scoring records alone ${wn.brierHist.toFixed(3)}` : ''}. The simulation now leans on both, so it should land near the line. The simulation's favourite won ${pct(wn.pickedWinner, 1)} of the time, and ${pct(wn.scoreIn80, 1)} of real team scores landed inside the simulated 10th–90th percentile range (80% is perfect).${bt.spread ? ` Width check, where 1.00 means the simulated spread is as wide as real results and lower means too wide: team scores ${bt.spread.zScore.toFixed(2)}, winning margins ${bt.spread.zMargin.toFixed(2)}, game totals ${bt.spread.zTotal.toFixed(2)}.` : ''}</p></div>
      ${ptg ? `<div><h3 class="ws-sub">Decisions per team per game</h3><div class="table-wrap"><table class="data"><thead><tr><th>Decision</th><th class="num">Simulated</th><th class="num">Real ${esc(String(bt.season))}</th><th></th></tr></thead><tbody>
        ${callRow('Fourth-down tries', 'GO', 'each team has its own rate')}${callRow('Punts', 'PUNT')}${callRow('Field-goal tries', 'FGA', 'on any down when a half is about to end')}
        ${callRow('Kneel-downs', 'KNEEL', 'to run out a half or a lead')}${callRow('Spikes', 'SPIKE', 'out of timeouts, clock running')}${callRow('Timeouts by the offense', 'TMO', 'in the two-minute drill')}</tbody></table></div>
        <p class="foot muted">Real rates are ESPN team totals. The simulation still punts more than real teams: it has no penalties, so drives are never extended by an automatic first down.</p></div>` : ''}
    </div>` : ''}
    <div class="grid-2">
      <div><h3 class="ws-sub">Player scores against simulated ranges</h3><div class="table-wrap"><table class="data"><thead><tr><th>Group</th><th class="num">Player-games</th><th class="num" title="80% is perfect">In 80% range</th><th class="num" title="50% is perfect">In 50% range</th><th class="num" title="10% is perfect">Below it</th><th class="num" title="10% is perfect">Above it</th><th class="num" title="Actual minus simulated average">Bias</th><th class="num" title="The same check with the engine's untouched spread (no trait nudge, no scale)">Untouched</th></tr></thead><tbody>
        ${grp('Everyone', P0.all, plain?.all)}${['QB', 'RB', 'WR', 'TE'].map((k) => grp(posBadge(k), P0.pos[k], plain?.pos[k])).join('')}
        ${grp('Projected 5–10', P0.proj['5-10'], plain?.proj['5-10'])}${grp('Projected 10–15', P0.proj['10-15'], plain?.proj['10-15'])}${grp('Projected 15+', P0.proj['15+'], plain?.proj['15+'])}
        ${grp('Traits say steadier', P0.swing.steadier, plain?.swing.steadier)}${grp('Traits say swingier', P0.swing.swingier, plain?.swing.swingier)}</tbody></table></div>
        <p class="foot muted">"Below it" and "above it" count real scores under the 10th and over the 90th percentile. A negative bias means players scored less than projected on average.</p></div>
      <div><h3 class="ws-sub">Closing prop lines against results</h3><div class="table-wrap"><table class="data"><thead><tr><th>Market</th><th class="num">Lines</th><th class="num" title="Sim middle minus line">Sim lean</th><th class="num">Sim over %</th><th class="num">Went over</th><th class="num" title="How often the real result landed inside the simulated 80% range for that stat">In 80% range</th></tr></thead><tbody>
        ${pr.markets.slice().sort((a, b) => b.n - a.n).map((m) => `<tr><td>${esc(m.label)}</td><td class="num">${m.n.toLocaleString()}</td><td class="num">${signed(m.bias, 2)}</td><td class="num">${pct(m.pOver)}</td><td class="num">${m.wentOver == null ? '–' : pct(m.wentOver)}</td><td class="num"><b>${m.in80 == null ? '–' : pct(m.in80)}</b></td></tr>`).join('')}</tbody></table></div>
        ${g ? `<p class="foot muted">Games: the simulated total missed the final score by ${fmt1(g.maeSimActual)} points on average and the over/under by ${fmt1(g.maeLineActual)}; the simulation picked the winner in ${pct(g.favSim)} of games and the betting favourite won ${pct(g.favLine)}.</p>` : ''}</div>
    </div>
    ${bt.volModel ? `<p class="foot muted">Volatility model: across ${bt.volModel.pairs} pairs of back-to-back seasons, a player's own boom-or-bust record carried over with a correlation of only ${bt.volModel.persistence.toFixed(2)}, so it gets very little weight. Refresh this section with <code>node tools/evals.mjs</code>.</p>` : ''}</div>`;
}

/* ------------------------------------------------------------------ render */
function renderResult(res, ctx, out) {
  const S = ctx.S;
  if (res.empty) { out.innerHTML = `<div class="card"><p class="muted">Sleeper has no projections or schedule for Week ${res.w}.</p></div>`; return; }
  const mine = null; // league-wide: no team is singled out
  const myPair = mine && res.pairs.find((p) => p.a === mine || p.b === mine);
  const snaps = res.gs.reduce((a, g) => a + g.tc[P.TC.DROP] + g.tc[P.TC.RUN] + g.tc[P.TC.KNEEL] + g.tc[P.NTC + P.TC.DROP] + g.tc[P.NTC + P.TC.RUN] + g.tc[P.NTC + P.TC.KNEEL], 0);
  const myWin = myPair ? (myPair.a === mine ? myPair.pA : 1 - myPair.pA) : null;
  const opp = myPair ? (myPair.a === mine ? myPair.b : myPair.a) : null;
  const hasGames = res.W.games.length > 0;
  const note = res.backtest
    ? `<p class="muted ws-note">Week ${res.w} is already final, so this is a <b>backtest</b>: the games are simulated from that week's pre-game projections with no knowledge of the results, and the actual scores are shown next to them (the diamonds on the charts). Players who were ruled out that week already had no projection, so only in-game injuries are simulated.</p>`
    : res.lockedGames ? `<p class="muted ws-note">${res.lockedGames} NFL game${res.lockedGames > 1 ? 's have' : ' has'} already kicked off. Points from those games are locked in and only the rest is simulated.</p>` : '';
  const players = hasGames ? playersBlock(res, ctx, 'starters') : null;
  const lf = res.lineFit, pf = res.propFit;
  out.innerHTML = `
    <div class="tiles">
      <div class="tile"><div class="tile-k">Simulations</div><div class="tile-v">${res.N.toLocaleString()}</div><div class="tile-s">${res.W.games.length} NFL games · ${Math.round(snaps).toLocaleString()} snaps played${res.cached ? ' · saved run' : ` · ${(res.ms / 1000).toFixed(1)}s`}</div></div>
      ${myWin != null ? `<div class="tile"><div class="tile-k">${esc(mine.t.name)}</div><div class="tile-v">${pct(myWin)} to win</div><div class="tile-s">vs ${esc(opp.t.name)} · ${fmt1(mine.mean)} – ${fmt1(opp.mean)}${S.medianGame ? ` · beat median ${pct(mine.pMed)}` : ''}</div></div>` : ''}
      ${hasGames ? `<div class="tile"><div class="tile-k">Match to Sleeper</div><div class="tile-v">±${res.mae.toFixed(2)} pts</div><div class="tile-s">average gap per player between the sim and Sleeper's projection</div></div>` : ''}
      ${lf ? `<div class="tile"><div class="tile-k">Game over/unders</div><div class="tile-v">±${lf.gap.toFixed(1)} pts</div><div class="tile-s">sim averages ${fmt1(lf.sim)} total points per game · lines average ${fmt1(lf.vegas)} · the simulation leans on them</div></div>` : ''}
      ${pf ? `<div class="tile"><div class="tile-k">Check: player props</div><div class="tile-v">${pct(pf.near)} agree</div><div class="tile-s">of ${pf.n} yardage and volume lines have the sim's over between 40% and 60%</div></div>` : ''}
    </div>
    ${note}
    <div class="card"><div class="card-head"><h2>Fantasy matchups · Week ${res.w}</h2><span class="muted">${res.teams[0]?.lineupSrc === 'best' ? 'lineups not set yet, so each team uses its best projected lineup' : 'using the lineups set on Sleeper'}</span></div>
      ${matchupPanels(res, S, mine)}
      <p class="foot muted">Each curve shows how often a team lands at each score (10-point bands, same scale in every chart). The bar is the share of simulations each side wins; short dashes mark the average${res.backtest ? '; diamonds mark the actual score' : ''}.</p>
      ${matchupTable(res, S)}</div>
    ${hasGames ? `<div class="card"><div class="card-head"><h2>NFL games</h2><span class="muted">${res.N.toLocaleString()} plays of each game</span></div>
      ${nflPanels(res)}
      <p class="foot muted">How often each team scores in each 7-point band (same scale in every chart). Left team is the visitor. Click any game to watch one simulation of it on the field, with each team's 10th and 90th percentile scores.</p>
      ${nflTable(res)}</div>
    ${injuryBlock(res, ctx)}
    <div class="card"><div class="card-head"><h2>Ask the sims</h2><span class="muted">any question about a player or team hitting a score</span></div>
      <div class="filters ws-ask"><select id="ws-a">${askOptions(res)}</select><span class="muted">scores at least</span><input id="ws-xa" type="number" value="20" step="1"><span class="muted">and</span>
        <select id="ws-b"><option value="">(nobody else)</option>${askOptions(res)}</select><span class="muted">at least</span><input id="ws-xb" type="number" value="20" step="1"></div>
      <div id="ws-answer" class="ws-answer"></div></div>
    <div class="card"><div class="card-head"><h2>Players</h2><div class="seg" id="ws-pmode"><button data-v="starters" class="active">Starters</button><button data-v="rostered">All rostered</button><button data-v="all">Everyone</button></div></div>
      <p class="muted small ws-rngkey"><span class="ws-rng"><span class="t"><span class="b10" style="left:5%;width:90%"></span><span class="b25" style="left:30%;width:38%"></span><i class="pj" style="left:44%"></i><i class="mn" style="left:52%"></i></span></span> thin bar: 10th–90th percentile · thick bar: middle half of outcomes · dot: sim average · tick: Sleeper projection. <b>Swing</b> is how far his score typically lands from his average, as a share of it: two players with the same average can have very different ranges. <b>Sits · leaves early</b> is his chance of being inactive, then of leaving the game hurt.</p>
      <div id="ws-players">${players.html}</div></div>
    <h2 class="ws-h">What it is tuned to</h2>
    ${tunedBlock(res)}
    ${linesBlock(res)}
    ${propsBlock(res)}
    <h2 class="ws-h">What it is checked against <span class="muted">(never tuned to)</span></h2>
    <div id="ws-bt"></div>` : ''}
    <div class="card prose"><div class="card-head"><h2>What the simulation does</h2></div><ul>
      <li><b>Snap by snap.</b> Each game tracks down, distance, field position, clock, score and timeouts. Drives end in touchdowns, field goals, punts, turnovers or downs, and turnovers and punts are occasionally returned for a score.</li>
      <li><b>Play calling follows the situation.</b> Teams pass more on third-and-long and when trailing late, run more with a lead, hurry in the two-minute drill, go for it on fourth down when they must, and kneel when the clock lets them.</li>
      <li><b>Who gets the ball.</b> Targets and carries are dealt by each player's share of his team's projected targets and carries, with game-to-game noise and a separate red-zone pecking order.</li>
      <li><b>Injuries.</b> Before each simulated game, players on the injury report may be ruled out (Questionable 25%, Doubtful 90%), and anyone can be a late scratch. During it, players leave early at the rates real regulars have since 2023. Teammates pick up the work, a weaker backup takes over at quarterback, and fantasy managers swap in a bench player when a starter is ruled out before kickoff.</li>
      <li><b>How wide each player's range is.</b> Most of it comes out of the game itself: few touches, touchdown dependence and deep targets all make a player swing more. Four seasons of game logs show a player's own boom-or-bust record barely repeats from one year to the next, so it gets almost no weight; traits that do repeat a little (touchdown share, yards per touch, uneven workload, catch rate) nudge the range by up to about 8%. One overall scale is set so that real scores land inside the 80% range 80% of the time.</li>
      <li><b>Weather.</b> Outdoor games draw wind, temperature and rain from the forecast for the hours after kickoff when it is worse than the stadium's seasonal normal, and from the normal otherwise (projections already assume normal conditions). Wind and rain cut passing and kicking and tilt play calling to the run. Indoor games are unaffected.</li>
      <li><b>Tuned to a blend of four sources.</b> Sleeper's projections are the starting point for every player. Who gets the ball is ${pct(EQUITY_W)} the player's history on his team and ${pct(1 - EQUITY_W)} his projected share. A player with prop lines posted then moves ${pct(PROP_W)} of the way toward them. Each game is played a few thousand times to tune pace, run/pass mix, each player's share, yards per touch and touchdowns until the averages match those targets, and the team's scoring is then moved toward the betting line and its own record.</li>
      <li><b>Game lines and team history set the scoring level.</b> Each team's scoring starts from the week's projections, then moves ${pct(W_LINE)} of the way toward the game's betting line and ${pct(W_HIST)} toward the team's own scoring record (points scored and allowed this season and last, adjusted for opponents, recent games counting most). A game with no line yet moves ${pct(W_HIST_ALONE)} toward the record. </li>
      <li><b>Player prop lines are the main target for the players who have them.</b> A sportsbook's line for a player's yards, attempts, completions or catches is first turned into the average that players with that line really post, and his numbers then move ${pct(PROP_W)} of the way from the projection toward it. Touchdowns follow only halfway. A player with no line posted (most of them early in the week) keeps the projection and history blend. The real results of every finished week are what the simulation is graded against.</li>
      <li><b>Used everywhere.</b> The win odds on Standings and Matchups and the playoff odds are computed from these same simulated games.</li>
      <li><b>Not modelled.</b> Penalties and kickoff-return touchdowns. Injuries are drawn fresh for each week, so a player hurt in one simulated week is not carried as hurt into the next.</li></ul></div>`;
  if (!hasGames) return;
  players.mount();
  fetch(`data/evals/backtest_${S.season}.json`).then((r) => (r.ok ? r.json() : null)).then((bt) => { const el = out.querySelector('#ws-bt'); if (bt && el) el.innerHTML = backtestBlock(bt); }).catch(() => {});

  // interactions
  const answer = () => { out.querySelector('#ws-answer').innerHTML = askAnswer(res, out.querySelector('#ws-a').value, Number(out.querySelector('#ws-xa').value) || 0, out.querySelector('#ws-b').value, Number(out.querySelector('#ws-xb').value) || 0); };
  if (mine) { out.querySelector('#ws-a').value = `t:${mine.rid}`; out.querySelector('#ws-xa').value = Math.round(mine.mean / 5) * 5; }
  if (opp) { out.querySelector('#ws-b').value = `t:${opp.rid}`; out.querySelector('#ws-xb').value = Math.round(opp.mean / 5) * 5; }
  out.querySelectorAll('.ws-ask select, .ws-ask input').forEach((el) => el.addEventListener('input', answer));
  answer();
  out.querySelector('#ws-pmode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    out.querySelectorAll('#ws-pmode button').forEach((x) => x.classList.toggle('active', x === b));
    const t = playersBlock(res, ctx, b.dataset.v); out.querySelector('#ws-players').innerHTML = t.html; t.mount();
  });
  out.querySelectorAll('.ws-game').forEach((el) => {
    const open = () => openField(ctx, res, Number(el.dataset.g));
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } });
  });
}

/* ------------------------------------------------------------------- view */
export default async function weeklysim(ctx, weekParam) {
  const S = ctx.S;
  const dflt = S.curWeek || Math.max(1, S.completed);
  const w = Math.min(S.lastWeek, Math.max(1, Number(weekParam) || dflt));
  const weeks = S.weeks.map((x) => `<a href="#/weeklysim/${x}" class="${x === w ? 'active' : ''} ${x > (S.curWeek || S.completed) ? 'future' : ''} ${x >= S.pws ? 'po' : ''}" title="${x >= S.pws ? 'Playoffs' : x <= S.completed ? 'Final (backtest)' : ''}">${x}</a>`).join('');
  const html = `<div class="card"><div class="card-head"><h2>Weekly simulation</h2><span class="muted">every NFL game played snap by snap, then added up into fantasy scores</span></div>
    <div class="weeks">${weeks}</div>
    <div class="filters"><div class="seg" id="ws-trials">${TRIALS.map((n) => `<button data-n="${n}" class="${n === ctx.wsTrials ? 'active' : ''}">${n.toLocaleString()}</button>`).join('')}</div>
      <button class="btn primary" id="ws-run">Run again</button><span class="muted small" id="ws-status"></span></div>
    <div class="ws-progress"><span id="ws-bar"></span></div></div>
    <div id="ws-out"></div>`;
  const mount = (root) => {
    const out = root.querySelector('#ws-out'), statusEl = root.querySelector('#ws-status'), barEl = root.querySelector('#ws-bar'), btn = root.querySelector('#ws-run');
    // per page, not per module: a week opened while another week is still simulating must start its own run
    let pick = ctx.wsTrials, running = false;
    const status = (s) => { if (statusEl.isConnected) statusEl.textContent = s; };
    const bar = (f) => { if (barEl.isConnected) { barEl.style.width = `${Math.round(f * 100)}%`; barEl.parentElement.classList.toggle('on', f > 0 && f < 1); } };
    const onProgress = (f, msg) => { bar(f); if (msg) status(msg); };
    const go = async (force) => {
      if (running) return;
      running = true; btn.disabled = true;
      if (!out.innerHTML) status('Simulating…');
      try {
        const res = await ctx.weekSim(w, { force, trials: force ? pick : undefined, onProgress });
        if (out.isConnected) { renderResult(res, ctx, out); status(res.empty ? '' : `${res.N.toLocaleString()} simulations · ${res.chainOf ? `each one continues the same simulation of Week ${w - 1} · ` : ''}${res.cached ? 'saved run, ' : ''}finished ${res.at.toLocaleTimeString()} · also used for Matchups, Standings and Playoff odds`); }
      } catch (err) {
        console.error(err);
        if (out.isConnected) { out.innerHTML = `<div class="card error"><p>The simulation failed: ${esc(err.message)}</p></div>`; status(''); }
      } finally { running = false; if (btn.isConnected) btn.disabled = false; bar(1); }
    };
    root.querySelector('#ws-trials').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      pick = Number(b.dataset.n);
      root.querySelectorAll('#ws-trials button').forEach((x) => x.classList.toggle('active', x === b));
      go(true);
    });
    btn.addEventListener('click', () => go(true));
    go(false);
  };
  return { html, mount };
}
