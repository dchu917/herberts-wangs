import { esc, pct, teamChip, playerCell, by, fmt1 } from '../util.js';
import { seqColor, seqText } from '../charts.js';
import { loadTradedPicks, loadDrafts, loadDraftPicks } from '../data.js';

export default async function draft(ctx) {
  const S = ctx.S;
  const [traded, drafts] = await Promise.all([loadTradedPicks(S), loadDrafts(S)]);
  const N = S.teams.length;
  const rounds = S.settings.draft_rounds || 4;
  let sim = null;
  if (ctx.canSim() || S.complete) { try { sim = await ctx.sim(); } catch (e) { console.warn(e); } }
  const nextSeason = String(Number(S.season) + 1);
  const ownerOf = (season, round, rid) => traded.find((p) => p.season === season && p.round === round && p.roster_id === rid)?.owner_id ?? rid;

  // ---- projected order for next draft ----
  let order;
  if (sim) {
    order = S.teams.map((t) => ({ t, exp: sim.byRid[t.rid].pick.reduce((s, p, k) => s + p * (k + 1), 0), dist: sim.byRid[t.rid].pick })).sort(by((x) => x.exp, 1));
  } else {
    order = [...S.standings].reverse().map((t) => ({ t, exp: null, dist: null }));
  }
  const board = Array.from({ length: rounds }, (_, r) => `<div class="draft-round"><div class="dr-label">Round ${r + 1}</div><div class="dr-picks">${order.map((o, k) => {
    const owner = ctx.team(ownerOf(nextSeason, r + 1, o.t.rid));
    const via = owner.rid !== o.t.rid;
    return `<div class="dr-pick ${via ? 'traded' : ''}" data-tip="${esc(`<b>${r + 1}.${String(k + 1).padStart(2, '0')}</b> owned by ${esc(owner.name)}${via ? `<br>originally ${esc(o.t.name)}` : ''}${o.exp ? `<br>${esc(o.t.name)} expected slot ${o.exp.toFixed(1)}` : ''}`)}"><span class="dr-no">${r + 1}.${String(k + 1).padStart(2, '0')}</span>${teamChip(owner, { size: 20, link: false })}${via ? `<span class="dr-via">via ${esc(o.t.name)}</span>` : ''}</div>`;
  }).join('')}</div></div>`).join('');

  // ---- pick odds heatmap ----
  const heat = sim ? `<div class="card"><div class="card-head"><h2>${nextSeason} draft slot odds</h2><span class="muted">From ${sim.trials.toLocaleString()} simulated finishes · non-playoff teams pick 1–${N - S.nPlayoff} in reverse seed order; playoff teams pick by elimination round, champion last</span></div>
    <div class="table-wrap"><table class="data heat"><thead><tr><th>Original team</th>${Array.from({ length: N }, (_, k) => `<th class="num">${k + 1}</th>`).join('')}<th class="num">Avg</th></tr></thead><tbody>${order.map((o) => `<tr><td>${teamChip(o.t, { size: 18 })}</td>${o.dist.map((p, k) => `<td class="hc" style="background:${p > 0.0005 ? seqColor(Math.sqrt(p)) : 'transparent'};color:${seqText(Math.sqrt(p))}" data-tip="${esc(`${esc(o.t.name)} · pick ${k + 1}: <b>${pct(p, 1)}</b>`)}">${p >= 0.005 ? Math.round(p * 100) : p > 0 ? '·' : ''}</td>`).join('')}<td class="num">${o.exp.toFixed(1)}</td></tr>`).join('')}</tbody></table></div><p class="muted small">Cells show percent chance; “·” is under 0.5%.</p></div>` : '';

  // ---- future pick ownership ----
  const seasons = [...new Set([nextSeason, String(Number(S.season) + 2), String(Number(S.season) + 3), ...traded.map((p) => p.season)])].filter((y) => Number(y) > Number(S.season)).sort().slice(0, 3);
  const capRows = S.teams.map((t) => {
    const cells = seasons.map((y) => {
      const mine = [];
      for (let r = 1; r <= rounds; r++) for (const o of S.teams) if (ownerOf(y, r, o.rid) === t.rid) mine.push({ r, o });
      return { y, mine };
    });
    const firsts = cells.reduce((s, c) => s + c.mine.filter((m) => m.r === 1).length, 0);
    const total = cells.reduce((s, c) => s + c.mine.length, 0);
    return { t, cells, firsts, total };
  }).sort(by((x) => x.firsts * 100 + x.total, -1));
  const capital = `<div class="card"><div class="card-head"><h2>Future draft capital</h2><span class="muted">Every pick each team owns, from Sleeper's traded-picks ledger</span></div><div class="table-wrap"><table class="data capital"><thead><tr><th>Team</th>${seasons.map((y) => `<th>${y}</th>`).join('')}<th class="num">1sts</th><th class="num">Total</th></tr></thead><tbody>${capRows.map((c) => `<tr><td>${teamChip(c.t, { size: 20 })}</td>${c.cells.map((cell) => `<td>${cell.mine.sort(by((m) => m.r, 1)).map((m) => `<span class="pick-chip r${m.r}" title="${m.o.rid === c.t.rid ? 'Own pick' : `via ${esc(m.o.name)}`}">${m.r}${m.o.rid !== c.t.rid ? '*' : ''}</span>`).join('') || '<span class="muted">—</span>'}</td>`).join('')}<td class="num"><b>${c.firsts}</b></td><td class="num">${c.total}</td></tr>`).join('')}</tbody></table></div><p class="muted small">Numbers are rounds; * marks a pick acquired by trade (hover for original owner).</p></div>`;

  // ---- past draft boards for this season ----
  let pastBoards = '';
  for (const d of drafts.filter((x) => x.status === 'complete').sort(by((x) => x.start_time || 0, -1))) {
    const picks = await loadDraftPicks(d.draft_id);
    if (!picks.length) continue;
    const R = Math.max(...picks.map((p) => p.round));
    const teamsN = Math.max(...picks.map((p) => p.draft_slot));
    const grid = Array.from({ length: R }, (_, r) => `<div class="db-row"><div class="dr-label">R${r + 1}</div>${Array.from({ length: teamsN }, (_, s) => {
      const p = picks.find((x) => x.round === r + 1 && x.draft_slot === s + 1);
      if (!p) return '<div class="db-cell empty"></div>';
      const by_ = S.teams.find((t) => t.rid === p.roster_id) || S.teams.find((t) => t.ownerId === p.picked_by);
      const m = p.metadata || {};
      return `<div class="db-cell pos-bg-${esc(m.position)}" data-player="${esc(p.player_id)}" data-tip="${esc(`<b>${p.round}.${String(p.pick_no - (p.round - 1) * teamsN).padStart(2, '0')}</b> ${esc(m.first_name)} ${esc(m.last_name)} (${esc(m.position)}, ${esc(m.team || 'FA')})<br>picked by ${esc(by_?.name || '?')}`)}"><span class="db-no">${p.round}.${String(p.pick_no - (p.round - 1) * teamsN).padStart(2, '0')}</span><span class="db-name">${esc(m.first_name?.[0] || '')}. ${esc(m.last_name || '')}</span><span class="db-meta">${esc(m.position || '')} · ${esc(by_?.name || '')}</span></div>`;
    }).join('')}</div>`).join('');
    pastBoards += `<div class="card"><div class="card-head"><h2>${esc(d.season)} ${d.settings?.rounds && d.settings.rounds <= 6 ? 'rookie' : ''} draft</h2><span class="muted">${esc(d.type)} · ${picks.length} picks</span></div><div class="draft-board">${grid}</div></div>`;
  }

  return `<div class="card"><div class="card-head"><h2>${nextSeason} draft order${sim && !S.complete ? ' (projected)' : ''}</h2><span class="muted">${sim ? 'Ordered by expected slot' : 'Reverse standings'} · tiles show who currently owns each pick</span></div><div class="draft-grid">${board}</div></div>${heat}${capital}${pastBoards}`;
}
