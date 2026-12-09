// One fantasy matchup, opened by clicking it anywhere on the site (any element carrying
// data-matchup="week:rosterA:rosterB"). Everything comes from that week's simulation: each side's
// score in every simulated version of the week's NFL games.
import { esc, fmt1, pct, teamChip, posBadge, signed } from '../util.js';
import { openField } from './field.js';
import { buildWeekPlay, weekPlayHtml, mountWeekPlay } from './weekplay.js';

const quant = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
function corr(a, b) {
  const n = a.length; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}

function dialog() {
  let dlg = document.querySelector('#matchup-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'matchup-dialog'; dlg.setAttribute('aria-label', 'Matchup');
    dlg.innerHTML = '<button class="dlg-close" aria-label="Close">✕</button><div class="dlg-body"></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('.dlg-close') || e.target.closest('a.chip')) dlg.close(); });
  }
  return dlg;
}

export async function openMatchup(ctx, { w, a, b }) {
  const S = ctx.S, dlg = dialog(), body = dlg.querySelector('.dlg-body');
  const ta = ctx.team(a), tb = ctx.team(b);
  if (!ta || !tb) return;
  body.innerHTML = `<div class="fld-top"><h2>${esc(ta.name)} <span class="muted">vs</span> ${esc(tb.name)}</h2><span class="muted small">Week ${w}</span></div><div class="loading">Simulating Week ${w}…</div>`;
  if (!dlg.open) dlg.showModal();
  let res;
  try { res = await ctx.weekSim(w, { S }); } catch (e) { body.querySelector('.loading').textContent = `Could not simulate Week ${w}: ${e.message || e}`; return; }
  if (!dlg.open) return;
  const A = res.byRid?.get(a), B = res.byRid?.get(b);
  if (res.empty || !A || !B) { body.querySelector('.loading').textContent = `No simulation for Week ${w}: there are no projections for it yet.`; return; }
  const N = res.N, margin = new Float32Array(N);
  let wa = 0; for (let t = 0; t < N; t++) { margin[t] = A.score[t] - B.score[t]; wa += margin[t] > 0 ? 1 : margin[t] === 0 ? 0.5 : 0; }
  const pA = wa / N, ms = Float32Array.from(margin).sort();
  const gameOf = (p) => res.W.games.findIndex((g) => g.id === p.game);
  const lineup = (X) => {
    const sim = new Map(X.starters.map((s) => [s.pid, s])), mrow = (S.matchups[w] || []).find((r) => r.roster_id === X.rid);
    const rows = X.lineup.map((pid, si) => {
      const slot = (S.starterSlots[si] || '').replace('SUPER_FLEX', 'SF').replace('REC_FLEX', 'W/T'), pl = ctx.players[pid], s = sim.get(pid);
      const name = pl ? `<button class="player" data-player="${esc(pid)}"><span class="player-text"><span class="player-name">${esc(pl.name)}</span></span></button>` : '<span class="muted">Empty</span>';
      const act = res.backtest ? mrow?.players_points?.[pid] : null;
      if (!s) return `<tr><td class="muted small">${esc(slot)}</td><td>${pl ? posBadge(pl.pos) : ''} ${name}</td><td class="muted small">${pl?.team ? esc(pl.team) : ''}</td><td class="num muted">–</td><td class="num muted">–</td><td class="num">${act != null ? `<b>${fmt1(act)}</b>` : mrow?.players_points?.[pid] != null ? fmt1(mrow.players_points[pid]) : '<span class="muted">–</span>'}</td></tr>`;
      const p = res.W.players[s.ix], v = Float32Array.from(res.pts.subarray(s.ix * N, (s.ix + 1) * N)).sort(), gi = gameOf(p);
      let m = 0; for (let t = 0; t < N; t++) m += v[t]; m /= N;
      return `<tr><td class="muted small">${esc(slot)}</td><td>${posBadge(p.pos)} ${name}</td>
        <td>${gi >= 0 ? `<button class="btn mu-game" data-gi="${gi}" title="Watch a simulated ${esc(res.W.games[gi].away)} at ${esc(res.W.games[gi].home)} game">${esc(p.team)} <span class="muted">v</span> ${esc(p.opp)}</button>` : esc(p.team || '')}</td>
        <td class="num muted">${fmt1(p.projPts)}</td><td class="num"><b>${fmt1(m)}</b> <span class="muted small">${fmt1(quant(v, 0.1))}–${fmt1(quant(v, 0.9))}</span></td>
        <td class="num">${act != null ? `<b>${fmt1(act)}</b>` : '<span class="muted">–</span>'}</td></tr>`;
    }).join('');
    return `<div><h3>${teamChip(X.t, { size: 22 })}</h3><div class="table-wrap"><table class="data mu-lineup"><thead><tr><th></th><th>Starter</th><th>NFL game</th><th class="num" title="Sleeper's projection">Proj</th><th class="num" title="Simulated average and 10th to 90th percentile">Sim · range</th><th class="num">${res.backtest ? 'Actual' : 'So far'}</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  };
  // who decides it: how closely each starter's score tracks the final margin
  const swing = [[A, 1], [B, -1]].flatMap(([X, sign]) => X.starters.map((s) => ({ X, p: res.W.players[s.ix], r: sign * corr(res.pts.subarray(s.ix * N, (s.ix + 1) * N), margin) })))
    .sort((x, y) => Math.abs(y.r) - Math.abs(x.r)).slice(0, 6);
  const shared = new Map();
  for (const [X, k] of [[A, 'a'], [B, 'b']]) for (const s of X.starters) { const gi = gameOf(res.W.players[s.ix]); if (gi >= 0) { const o = shared.get(gi) || { a: 0, b: 0 }; o[k]++; shared.set(gi, o); } }
  const both = [...shared].filter(([, o]) => o.a && o.b).sort((x, y) => (y[1].a + y[1].b) - (x[1].a + x[1].b));
  const tile = (X, p, cls) => `<div class="tile"><div class="tile-k"><i class="fld-sw ${cls}"></i>${esc(X.t.name)}</div><div class="tile-v">${pct(p, p > 0.995 || p < 0.005 ? 1 : 0)}</div><div class="tile-s">average ${fmt1(X.mean)} · 10th–90th percentile ${fmt1(X.p10)}–${fmt1(X.p90)}${X.actual != null ? ` · actual <b>${fmt1(X.actual)}</b>` : ''}</div></div>`;
  let play = null; try { play = buildWeekPlay(ctx, res, A, B, w); } catch (e) { console.error(e); }
  // Picks: for each starter, whether he scores at or above his simulated median ("hits") or below it
  // ("misses"). The picks narrow the simulations to the ones where all of them came true.
  const cand = [[A, 'a'], [B, 'b']].flatMap(([X, sd]) => X.starters.map((s) => {
    const v = res.pts.subarray(s.ix * N, (s.ix + 1) * N), med = quant(Float32Array.from(v).sort(), 0.5);
    return { sd, ix: s.ix, p: res.W.players[s.ix], v, med };
  }));
  const picks = new Map(); // player index -> 'hit' | 'miss'
  const ok = (c, kind, t) => (kind === 'hit' ? c.v[t] >= c.med : c.v[t] < c.med);
  const matching = (skipIx = null) => { const on = cand.filter((c) => picks.has(c.ix) && c.ix !== skipIx), out = []; for (let t = 0; t < N; t++) if (on.every((c) => ok(c, picks.get(c.ix), t))) out.push(t); return out; };
  const winOf = (list, sd) => { if (!list.length) return null; let n = 0; for (const t of list) n += margin[t] > 0 ? 1 : margin[t] === 0 ? 0.5 : 0; return sd === 'a' ? n / list.length : 1 - n / list.length; };
  const pickRow = (c) => `<div class="mu-pick" data-ix="${c.ix}"><span class="mu-pick-nm">${posBadge(c.p.pos)} ${esc(c.p.name)} <span class="muted small">median ${fmt1(c.med)}</span></span>
    <span class="seg"><button data-pick="hit" title="Keep only the simulations where ${esc(c.p.name)} scores ${fmt1(c.med)} or more">Hits <b></b></button><button data-pick="miss" title="Keep only the simulations where ${esc(c.p.name)} scores under ${fmt1(c.med)}">Misses <b></b></button></span></div>`;
  const picksHtml = cand.length ? `<div class="mu-picks"><div class="mu-wk-head"><h3>Pick who hits his median</h3><button class="btn" data-clear>Clear picks</button></div>
    <p class="mu-pick-sum" aria-live="polite"></p>
    <div class="grid-2">${[[A, 'a'], [B, 'b']].map(([X, sd]) => `<div><div class="mu-pick-team"><i class="fld-sw ${sd === 'a' ? 'a' : 'h'}"></i>${esc(X.t.name)}</div>${cand.filter((c) => c.sd === sd).map(pickRow).join('')}</div>`).join('')}</div>
    <p class="muted small">The number on each button is that player's fantasy team's chance of winning the matchup in that case, given the picks already made. Median: the middle of his simulated scores, so each case is about half of the simulations. Picks stack, and the week below replays inside the simulations that match.</p></div>` : '';
  body.innerHTML = `<div class="fld-top"><h2>${teamChip(ta, { size: 26 })} <span class="muted">vs</span> ${teamChip(tb, { size: 26 })}</h2><span class="muted small">Week ${w}${w >= S.pws ? ' · playoffs' : ''} · ${N.toLocaleString()} simulations${res.backtest ? ' from what was known before kickoff' : ''}</span></div>
    <div class="mu-split" title="${esc(ta.name)} wins ${pct(pA, 1)}"><span class="a" style="flex:${Math.max(0.02, pA)}"></span><span class="h" style="flex:${Math.max(0.02, 1 - pA)}"></span></div>
    <div class="tiles">${tile(A, pA, 'a')}${tile(B, 1 - pA, 'h')}
      <div class="tile"><div class="tile-k">Margin</div><div class="tile-v">${esc(pA >= 0.5 ? ta.name : tb.name)} by ${fmt1(Math.abs(A.mean - B.mean))}</div><div class="tile-s">middle 80% of simulations: ${signed(quant(ms, 0.1), 1)} to ${signed(quant(ms, 0.9), 1)} for ${esc(ta.name)}</div></div></div>
    ${picksHtml}
    ${play ? weekPlayHtml(play) : ''}
    <div class="grid-2">${lineup(A)}${lineup(B)}</div>
    <div class="grid-2">
      <div><h3>Who decides it</h3><div class="table-wrap"><table class="data"><thead><tr><th>Starter</th><th>For</th><th class="num" title="How closely his score moves with his team's winning margin: 0 = not at all, 1 = completely">Link to the result</th></tr></thead><tbody>
        ${swing.map((x) => `<tr><td>${posBadge(x.p.pos)} ${esc(x.p.name)} <span class="muted small">${esc(x.p.team)}</span></td><td>${esc(x.X.t.name)}</td><td class="num"><b>${x.r.toFixed(2)}</b></td></tr>`).join('')}</tbody></table></div>
        <p class="muted small">The starters whose scores move most with the final margin across the simulations.</p></div>
      <div><h3>NFL games both sides share</h3>${both.length ? `<div class="mu-shared">${both.map(([gi, o]) => `<button class="btn mu-game" data-gi="${gi}">${esc(res.W.games[gi].away)} at ${esc(res.W.games[gi].home)} <span class="muted small">${o.a} v ${o.b} starters</span></button>`).join('')}</div>
        <p class="muted small">Starters from both teams play in these games, so the two fantasy scores rise and fall together there. Click a game to watch one simulation of it.</p>` : '<p class="muted small">No NFL game has starters from both teams.</p>'}</div>
    </div>`;
  const wp = play ? mountWeekPlay(body, ctx, res, play) : null;
  const pk = body.querySelector('.mu-picks');
  if (pk) {
    const all = Array.from({ length: N }, (_, t) => t), sum = pk.querySelector('.mu-pick-sum'), show = (p) => (p == null ? '–' : p > 0 && p < 0.01 ? '<1%' : p < 1 && p > 0.99 ? '>99%' : pct(p));
    const avg = (X, list) => { let v = 0; for (const t of list) v += X.score[t]; return v / list.length; };
    const paint = () => {
      const list = picks.size ? matching() : all;
      for (const c of cand) {
        const row = pk.querySelector(`.mu-pick[data-ix="${c.ix}"]`), base = picks.size ? matching(c.ix) : all;
        for (const kind of ['hit', 'miss']) { const btn = row.querySelector(`[data-pick="${kind}"]`); btn.classList.toggle('active', picks.get(c.ix) === kind); btn.querySelector('b').textContent = show(winOf(base.filter((t) => ok(c, kind, t)), c.sd)); }
      }
      pk.querySelector('[data-clear]').disabled = !picks.size;
      if (!picks.size) sum.innerHTML = `No picks yet: all ${N.toLocaleString()} simulations are in play. Click Hits or Misses on any starter to keep only the simulations where that happened.`;
      else if (!list.length) sum.innerHTML = `<b>No simulation matches all ${picks.size} picks.</b> The week below shows every simulation instead.`;
      else sum.innerHTML = `<b>${list.length.toLocaleString()}</b> of ${N.toLocaleString()} simulations match your ${picks.size} pick${picks.size > 1 ? 's' : ''} · <b>${esc(ta.name)} wins ${show(winOf(list, 'a'))}</b> <span class="muted">(${show(pA)} across all simulations)</span> · average ${esc(ta.name)} ${fmt1(avg(A, list))}, ${esc(tb.name)} ${fmt1(avg(B, list))}${list.length < 150 ? ' · <span class="muted">few simulations match, so treat this as rough</span>' : ''}`;
      if (play) { play.use(picks.size && list.length ? list : null); wp.refresh(); }
    };
    pk.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick]'), row = e.target.closest('.mu-pick');
      if (e.target.closest('[data-clear]')) picks.clear();
      else if (btn && row) { const ix = Number(row.dataset.ix); if (picks.get(ix) === btn.dataset.pick) picks.delete(ix); else picks.set(ix, btn.dataset.pick); }
      else return;
      paint();
    });
    paint();
  }
  body.querySelectorAll('.mu-game').forEach((el) => el.addEventListener('click', () => openField(ctx, res, Number(el.dataset.gi))));
}
