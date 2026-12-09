// How a fantasy matchup plays out through the week: the NFL games grouped into slates (Thursday night,
// Sunday early, ...), each side's running score after every slate, and the chance of winning from
// there. Three simulated weeks can be played: the base case (the median margin), a top-10% week for
// one side and a top-10% week for the other. Behind them sits the 10th to 90th percentile range of
// each side's running score across every simulation.
import { esc, fmt1, pct } from '../util.js';

const ET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hourCycle: 'h23' });
const BUCKETS = [[12, 'morning'], [15, 'early'], [19, 'late'], [99, 'night']];
/** kick: ESPN's kickoff time, or a bare date from the schedule. -> { key, label, short } */
export function slateOf(kick) {
  if (!kick) return { key: 'zz', label: 'Later', short: 'Later' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(kick)) { const day = new Date(`${kick}T17:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }); return { key: `${kick}:1`, label: day, short: day.slice(0, 3) }; }
  const p = Object.fromEntries(ET.formatToParts(new Date(kick)).map((x) => [x.type, x.value])), h = Number(p.hour) % 24;
  const bi = BUCKETS.findIndex(([end]) => h < end), name = BUCKETS[bi][1];
  return { key: `${p.year}-${p.month}-${p.day}:${bi}`, label: `${p.weekday} ${name}`, short: `${p.weekday.slice(0, 3)} ${name}` };
}

const quant = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/** Everything the view needs, computed once per matchup. */
export function buildWeekPlay(ctx, res, A, B, w) {
  const S = ctx.S, N = res.N, kicks = res.kicks || {};
  // slates, in kickoff order, from every game of the week
  const seen = new Map();
  const teamsOfWeek = new Set([...Object.keys(kicks), ...res.W.games.flatMap((g) => [g.home, g.away])]);
  for (const t of teamsOfWeek) { const s = slateOf(kicks[t]); if (!seen.has(s.key)) seen.set(s.key, { ...s, teams: new Set() }); seen.get(s.key).teams.add(t); }
  const slates = [...seen.values()].sort((x, y) => (x.key < y.key ? -1 : 1));
  const K = slates.length, kOfTeam = (t) => { const i = slates.findIndex((s) => s.teams.has(t)); return i < 0 ? K - 1 : i; };
  const kOfIx = (ix) => kOfTeam(res.W.players[ix].team);
  const gameList = (s) => { const out = []; for (const g of res.W.games) if (s.teams.has(g.home)) out.push(`${g.away} at ${g.home}`); const n = s.teams.size / 2 - out.length; if (n >= 1) out.push(`${Math.round(n)} already played`); return out; };

  // each side's points in every slate of every simulation (same rules as the weekly score: a starter
  // ruled out before kickoff is replaced by the best bench player who fits and is not already used)
  const side = (X) => {
    const parts = Array.from({ length: K }, () => new Float32Array(N));
    let fixed = 0;
    for (const l of X.locked || []) { const k = kOfTeam(l.team); fixed += l.pts; for (let i = 0; i < N; i++) parts[k][i] += l.pts; }
    const rest = (X.fixed || 0) - fixed; if (Math.abs(rest) > 0.005) for (let i = 0; i < N; i++) parts[0][i] += rest;
    const who = (i) => { // who scored for this side in simulation i
      const used = [], out = [];
      for (const l of X.locked || []) out.push({ k: kOfTeam(l.team), pid: l.pid, pts: l.pts, played: true });
      for (const s of X.starters) {
        const f = res.fl[s.ix * N + i];
        if (f !== 1) { out.push({ k: kOfIx(s.ix), ix: s.ix, pts: res.pts[s.ix * N + i], left: f === 2 }); continue; }
        const b = (s.subs || []).find((bx) => res.fl[bx * N + i] !== 1 && !used.includes(bx));
        if (b == null) { out.push({ k: kOfIx(s.ix), ix: s.ix, pts: 0, sat: true }); continue; }
        used.push(b); out.push({ k: kOfIx(b), ix: b, pts: res.pts[b * N + i], subFor: s.ix });
      }
      return out;
    };
    for (let i = 0; i < N; i++) for (const c of who(i)) if (!c.played) parts[c.k][i] += c.pts;
    const cum = []; let run = new Float32Array(N);
    for (let k = 0; k < K; k++) { const c = new Float32Array(N); for (let i = 0; i < N; i++) c[i] = run[i] + parts[k][i]; cum.push(c); run = c; }
    return { X, cum, band: null, who, total: cum[K - 1] };
  };
  const a = side(A), b = side(B);
  const margin = new Float32Array(N); for (let i = 0; i < N; i++) margin[i] = a.total[i] - b.total[i];
  // The view can be narrowed to some of the simulations (the ones matching the user's picks of who
  // hits his median): the shaded ranges, the three weeks on offer and the win chance all follow.
  const M = { slates, K, a, b, margin, N, n: N, idx: null, order: null };
  M.use = (list) => {
    const idx = list && list.length ? list : Array.from({ length: N }, (_, i) => i);
    M.idx = idx; M.n = idx.length; M.order = idx.slice().sort((x, y) => margin[x] - margin[y]);
    for (const sd of [a, b]) sd.band = sd.cum.map((c) => { const v = Float32Array.from(idx, (i) => c[i]).sort(); return [quant(v, 0.1), quant(v, 0.5), quant(v, 0.9)]; });
  };
  M.use(null);
  // a simulation that stands for a quantile of the margin: among the 1.5% of simulations around it,
  // the one whose two scores are most typical of that group (or, on a reshuffle, a random one)
  const pick = (q, shuffle = false) => {
    const order = M.order, n = order.length, c = Math.round(q * (n - 1)), half = Math.max(2, Math.round(n * 0.0075)), win = order.slice(Math.max(0, c - half), Math.min(n, c + half + 1));
    if (shuffle) return win[Math.floor(Math.random() * win.length)];
    const mA = win.reduce((s, i) => s + a.total[i], 0) / win.length;
    return win.reduce((best, i) => (Math.abs(a.total[i] - mA) < Math.abs(a.total[best] - mA) ? i : best), win[0]);
  };
  // chance A wins from the state after slate k of simulation t: today's margin plus what every
  // simulation says is still to come
  const winFromMargin = (now, k) => { // now: A's lead after slate k (k = -1: before kickoff)
    let n = 0;
    for (const j of M.idx) { const v = now + margin[j] - (k < 0 ? 0 : a.cum[k][j] - b.cum[k][j]); n += v > 0 ? 1 : v === 0 ? 0.5 : 0; }
    return n / M.n;
  };
  const winFrom = (t, k) => winFromMargin(k < 0 ? 0 : a.cum[k][t] - b.cum[k][t], k);
  // what really happened, for a finished week
  let actual = null;
  if (res.backtest) {
    const path = (X) => {
      const row = (S.matchups[w] || []).find((r) => r.roster_id === X.rid); if (!row?.players_points) return null;
      const per = new Array(K).fill(0), list = [];
      for (const pid of (row.starters || [])) { if (!pid || pid === '0') continue; const pl = res.W.players.find((p) => p.pid === pid), team = pl?.team || ctx.players[pid]?.team, k = kOfTeam(team), pts = row.players_points[pid] ?? 0; per[k] += pts; list.push({ k, pid, pts }); }
      let run = 0; return { cum: per.map((v) => (run += v)), list };
    };
    const pa = path(A), pb = path(B); if (pa && pb) actual = { a: pa, b: pb };
  }
  return Object.assign(M, { pick, winFrom, winFromMargin, gameList, actual });
}

const C = { a: 'var(--s1)', b: 'var(--s2)' };
const chance = (p) => (p > 0 && p < 0.01 ? '<1%' : p < 1 && p > 0.99 ? '>99%' : pct(p));
export function weekPlayHtml(M) {
  const an = esc(M.a.X.t.name), bn = esc(M.b.X.t.name);
  return `<div class="mu-week">
    <div class="mu-wk-head"><h3>How the week plays out</h3>
      <div class="seg" role="group" aria-label="Which simulated week to play">
        <button data-sc="base" class="active" title="The simulation at the median margin">Base case</button>
        <button data-sc="a" title="${an} does better than in 90% of simulations">Top 10% for ${an}</button>
        <button data-sc="b" title="${bn} does better than in 90% of simulations (the bottom 10% for ${an})">Top 10% for ${bn}</button>
        ${M.actual ? '<button data-sc="actual">What happened</button>' : ''}</div></div>
    <div class="mu-wk-ctl"><button class="btn primary" data-act="play">▶ Play the week</button><button class="btn" data-act="prev" aria-label="Back one slate">‹</button><button class="btn" data-act="next" aria-label="Forward one slate">›</button><button class="btn" data-act="other" title="Another simulation from the same part of the range">↻ Another like it</button><span class="mu-wk-status" aria-live="polite"></span></div>
    <div class="mu-chart-wrap"><svg class="mu-chart" viewBox="0 0 760 270" role="img" aria-label="Running fantasy score of both teams after each slate of NFL games"></svg><div class="mu-tip" hidden></div></div>
    <div class="table-wrap"><table class="data mu-slates"><thead><tr><th>Slate</th><th><i class="fld-sw a"></i>${an}</th><th class="num">Score</th><th class="num">Score</th><th><i class="fld-sw h"></i>${bn}</th><th class="num" title="Chance ${an} wins from this point: the margin so far plus what every simulation says is still to come">${an} wins</th></tr></thead><tbody></tbody></table></div>
    <p class="muted small">Shaded: where each side's running score sits in the middle 80% of the simulations (all ${M.N.toLocaleString()}, or the ones matching your picks above). Lines: the one simulated week picked above. A top-10% week is judged on the final margin, so one side's top 10% is the other's bottom 10%. The win chance after each slate adds what every simulation still has to come to the score so far.</p></div>`;
}

export function mountWeekPlay(root, ctx, res, M) {
  const box = root.querySelector('.mu-week'); if (!box) return;
  const svg = box.querySelector('.mu-chart'), tip = box.querySelector('.mu-tip'), tbody = box.querySelector('.mu-slates tbody'), status = box.querySelector('.mu-wk-status'), playBtn = box.querySelector('[data-act="play"]');
  const { K, slates, a, b } = M, Q = { base: 0.5, a: 0.9, b: 0.1 };
  const st = { sc: 'base', t: M.pick(0.5), step: K, timer: null };
  const W = 760, H = 270, L = 38, R = 150, T = 12, Bm = 40, x = (k) => L + (k + 1) * (W - L - R) / K, pname = (ix) => res.W.players[ix]?.name || '';
  const cumOf = (sd, k) => (k < 0 ? 0 : st.sc === 'actual' ? M.actual[sd].cum[k] : M[sd].cum[k][st.t]);
  let yMax = 100;
  const scale = () => { yMax = Math.ceil(Math.max(a.band[K - 1][2], b.band[K - 1][2], ...(M.actual ? [M.actual.a.cum[K - 1], M.actual.b.cum[K - 1]] : []), M.a.total[M.pick(0.9)], M.b.total[M.pick(0.1)], M.a.total[st.t], M.b.total[st.t]) * 1.06 / 20) * 20; };
  const y = (v) => T + (H - T - Bm) * (1 - v / yMax);
  const listOf = (sd, k) => (st.sc === 'actual' ? M.actual[sd].list.filter((c) => c.k === k).map((c) => ({ name: ctx.players[c.pid]?.name || c.pid, pts: c.pts }))
    : M[sd].who(st.t).filter((c) => c.k === k).map((c) => ({ name: c.ix != null ? pname(c.ix) : ctx.players[c.pid]?.name || c.pid, pts: c.pts, note: c.played ? 'played' : c.sat ? 'out, no sub' : c.subFor != null ? `in for ${pname(c.subFor)}` : c.left ? 'left hurt' : '' })));
  const winAt = (k) => (st.sc === 'actual' ? M.winFromMargin(k < 0 ? 0 : M.actual.a.cum[k] - M.actual.b.cum[k], k) : M.winFrom(st.t, k));

  function draw() {
    scale();
    const k = st.step - 1; // index of the last finished slate (-1 before kickoff)
    const band = (sd) => `<path d="M${x(-1)},${y(0)} ${M[sd].band.map((q, i) => `L${x(i)},${y(q[2])}`).join(' ')} ${M[sd].band.map((q, i) => `L${x(i)},${y(q[0])}`).reverse().join(' ')} Z" fill="${C[sd]}" opacity=".13"/>`;
    const line = (sd) => { const pts = [[x(-1), y(0)], ...Array.from({ length: st.step }, (_, i) => [x(i), y(cumOf(sd, i))])]; return `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${C[sd]}" stroke-width="2" stroke-linejoin="round"/>${pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${C[sd]}" stroke="var(--surface)" stroke-width="2"/>`).join('')}`; };
    const ticks = []; for (let v = 0; v <= yMax; v += yMax > 160 ? 40 : 20) ticks.push(v);
    // end labels, kept apart when the two scores are close
    let ya = y(cumOf('a', k)), yb = y(cumOf('b', k)); if (Math.abs(ya - yb) < 15) { const mid = (ya + yb) / 2, up = ya <= yb; ya = mid + (up ? -8 : 8); yb = mid + (up ? 8 : -8); }
    const lab = (sd, yy) => `<g transform="translate(${x(k) + 10},${yy})"><rect x="0" y="-5" width="9" height="9" rx="2" fill="${C[sd]}"/><text x="14" y="4" class="mu-lab"><tspan class="b">${fmt1(cumOf(sd, k))}</tspan> ${esc(M[sd].X.t.name.slice(0, 15))}</text></g>`;
    svg.innerHTML = `${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="mu-grid"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end" class="mu-ax">${v}</text>`).join('')}
      ${band('a')}${band('b')}
      <line x1="${x(k)}" x2="${x(k)}" y1="${T}" y2="${H - Bm}" class="mu-now"/>
      ${line('a')}${line('b')}${lab('a', ya)}${lab('b', yb)}
      <text x="${x(-1)}" y="${H - Bm + 15}" text-anchor="middle" class="mu-ax ${k === -1 ? 'on' : ''}">Start</text>
      ${slates.map((s, i) => { const [d, part] = s.short.split(' '); return `<text x="${x(i)}" y="${H - Bm + 15}" text-anchor="middle" class="mu-ax ${i === k ? 'on' : ''}">${esc(d)}</text>${part ? `<text x="${x(i)}" y="${H - Bm + 27}" text-anchor="middle" class="mu-ax ${i === k ? 'on' : ''}">${esc(part)}</text>` : ''}`; }).join('')}
      ${Array.from({ length: K + 1 }, (_, i) => `<rect class="mu-hit" data-k="${i - 1}" x="${x(i - 1) - (W - L - R) / K / 2}" y="${T}" width="${(W - L - R) / K}" height="${H - T - 6}" fill="transparent"/>`).join('')}`;
    const cell = (sd, i) => listOf(sd, i).map((c) => `<span class="mu-pl">${esc(c.name)} <b>${fmt1(c.pts)}</b>${c.note ? ` <span class="muted">(${esc(c.note)})</span>` : ''}</span>`).join('') || '<span class="muted">nobody</span>';
    tbody.innerHTML = slates.map((s, i) => { const shown = i <= k, p = shown ? winAt(i) : null;
      return `<tr data-k="${i}" class="${shown ? '' : 'future'} ${i === k ? 'now' : ''}" title="Jump to ${esc(s.label)}"><td><b>${esc(s.label)}</b><div class="muted small">${esc(M.gameList(s).join(' · '))}</div></td>
        <td>${shown ? cell('a', i) : '<span class="muted">to come</span>'}</td><td class="num"><b>${shown ? fmt1(cumOf('a', i)) : '–'}</b></td><td class="num"><b>${shown ? fmt1(cumOf('b', i)) : '–'}</b></td><td>${shown ? cell('b', i) : '<span class="muted">to come</span>'}</td>
        <td class="num">${p == null ? '–' : i === K - 1 ? (p > 0.5 ? 'Won' : p < 0.5 ? 'Lost' : 'Tied') : chance(p)}</td></tr>`; }).join('');
    const p = winAt(k), sa = cumOf('a', k), sb = cumOf('b', k), an = M.a.X.t.name, bn = M.b.X.t.name;
    tip.hidden = true;
    status.innerHTML = k < 0 ? `Before kickoff${p != null ? ` · ${esc(an)} wins ${chance(p)}` : ''}`
      : `After ${esc(slates[k].label)}: <b>${esc(an)} ${fmt1(sa)}</b>, <b>${esc(bn)} ${fmt1(sb)}</b>${k === K - 1 ? ` · ${sa === sb ? 'a tie' : `${esc(sa > sb ? an : bn)} wins by ${fmt1(Math.abs(sa - sb))}`}` : p != null ? ` · ${esc(an)} wins from here ${chance(p)}` : ''}`;
    box.querySelectorAll('[data-sc]').forEach((el) => el.classList.toggle('active', el.dataset.sc === st.sc));
    box.querySelector('[data-act="other"]').disabled = st.sc === 'actual';
    playBtn.textContent = st.timer ? '❚❚ Pause' : st.step >= K ? '▶ Play the week' : '▶ Resume';
  }
  const stop = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };
  const play = () => { stop(); if (st.step >= K) st.step = 0; draw(); st.timer = setInterval(() => { if (!box.isConnected) return stop(); st.step++; if (st.step >= K) stop(); draw(); }, 1300); draw(); };
  box.addEventListener('click', (e) => {
    const sc = e.target.closest('[data-sc]'), act = e.target.closest('[data-act]'), row = e.target.closest('.mu-slates tr[data-k]');
    if (sc) { stop(); st.sc = sc.dataset.sc; if (st.sc !== 'actual') st.t = M.pick(Q[st.sc]); st.step = K; draw(); }
    else if (act?.dataset.act === 'play') { if (st.timer) { stop(); draw(); } else play(); }
    else if (act?.dataset.act === 'prev') { stop(); st.step = Math.max(0, st.step - 1); draw(); }
    else if (act?.dataset.act === 'next') { stop(); st.step = Math.min(K, st.step + 1); draw(); }
    else if (act?.dataset.act === 'other') { stop(); st.t = M.pick(Q[st.sc], true); draw(); }
    else if (row) { stop(); st.step = Number(row.dataset.k) + 1; draw(); }
  });
  svg.addEventListener('mousemove', (e) => {
    const hit = e.target.closest('.mu-hit'); if (!hit) { tip.hidden = true; return; }
    const k = Number(hit.dataset.k), shown = k < st.step, r = box.querySelector('.mu-chart-wrap').getBoundingClientRect();
    const row = (sd) => `<div><i class="fld-sw ${sd === 'a' ? 'a' : 'h'}"></i>${esc(M[sd].X.t.name)} <b>${shown ? fmt1(cumOf(sd, k)) : '–'}</b>${k >= 0 ? ` <span class="muted">middle 80%: ${fmt1(M[sd].band[k][0])}–${fmt1(M[sd].band[k][2])}</span>` : ''}</div>`;
    const p = shown ? winAt(k) : null;
    tip.innerHTML = `<b>${k < 0 ? 'Before kickoff' : `After ${esc(slates[k].label)}`}</b>${row('a')}${row('b')}${p != null && k < K - 1 ? `<div class="muted">${esc(M.a.X.t.name)} wins ${k < 0 ? '' : 'from here '}${chance(p)}</div>` : ''}`;
    tip.hidden = false; tip.style.left = `${Math.min(r.width - 250, Math.max(0, e.clientX - r.left + 14))}px`; tip.style.top = `${Math.max(0, e.clientY - r.top - 20)}px`;
  });
  svg.addEventListener('mouseleave', () => { tip.hidden = true; });
  svg.addEventListener('click', (e) => { const hit = e.target.closest('.mu-hit'); if (hit) { stop(); st.step = Number(hit.dataset.k) + 1; draw(); } });
  root.closest('dialog')?.addEventListener('close', stop, { once: true });
  draw();
  // after M.use(...) narrowed or widened the simulations in play
  return { refresh() { stop(); if (st.sc !== 'actual') st.t = M.pick(Q[st.sc]); st.step = K; draw(); } };
}
