import { CONFIG } from './config.js';
import { clearCache, getPlayers } from './api.js';
import { discoverSeasons, loadSeason, clearSeasonCache, loadPlayerWeeks, loadSeasonStats } from './data.js';
import { computeSeason, projectWeek, projectFutureWeek } from './analytics.js';
import { simulate } from './sim.js';
import { initTooltips, lineChart } from './charts.js';
import { esc, fmt1, headshot, posBadge, teamChip, mean } from './util.js';
import { views, NAV } from './views/index.js';

const $ = (s) => document.querySelector(s);
const ctx = { seasons: [], seasonId: null, S: null, A: null, players: null, simCache: new Map(), weekCache: new Map() };

// ---- shared, cached computations ----
ctx.analytics = (S = ctx.S) => {
  const key = `A:${S.id}`;
  if (!ctx.weekCache.has(key)) ctx.weekCache.set(key, computeSeason(S, ctx.players));
  return ctx.weekCache.get(key);
};
ctx.projectWeek = (w, S = ctx.S) => {
  const key = `pw:${S.id}:${w}`;
  if (!ctx.weekCache.has(key)) {
    const A = ctx.analytics(S);
    const p = w === S.curWeek ? projectWeek(S, ctx.players, A, w) : projectFutureWeek(S, ctx.players, A, w);
    ctx.weekCache.set(key, p);
    p.catch(() => ctx.weekCache.delete(key));
  }
  return ctx.weekCache.get(key);
};
ctx.sim = (S = ctx.S) => {
  if (!ctx.simCache.has(S.id)) {
    const p = (async () => {
      const A = ctx.analytics(S);
      const dists = {};
      for (let w = S.completed + 1; w <= S.lastWeek; w++) dists[w] = await ctx.projectWeek(w, S);
      await new Promise((r) => setTimeout(r, 0));
      return simulate(S, A, dists, { trials: CONFIG.simTrials });
    })();
    ctx.simCache.set(S.id, p);
    p.catch(() => ctx.simCache.delete(S.id));
  }
  return ctx.simCache.get(S.id);
};
ctx.canSim = (S = ctx.S) => !S.complete && S.completed < S.lastWeek && S.completed > 0;
ctx.team = (rid, S = ctx.S) => S.teamById.get(Number(rid));
ctx.ownerOf = (pid, S = ctx.S) => S.teams.find((t) => t.players.includes(pid));

// ---- shell ----
function renderNav(view) {
  const active = view === 'team' ? 'teams' : view;
  $('#nav').innerHTML = NAV.map(([k, label]) => `<a href="#/${k}" class="${k === active ? 'active' : ''}" ${k === active ? 'aria-current="page"' : ''}>${label}</a>`).join('');
}

function renderHeader() {
  const S = ctx.S;
  const L = S.league;
  const av = L.avatar ? `<img src="https://sleepercdn.com/avatars/thumbs/${esc(L.avatar)}" alt="" width="56" height="56">` : '';
  let status;
  if (S.complete) status = `${S.season} season · complete`;
  else if (S.status === 'pre_draft' || S.status === 'drafting') status = `${S.season} season · ${S.status.replace('_', ' ')}`;
  else if (S.curWeek) status = `${S.season} · Week ${S.curWeek}${S.curWeek >= S.pws ? ' · Playoffs' : S.curWeek === S.regEnd ? ' · final regular-season week' : ''}`;
  else status = `${S.season} · through Week ${S.completed}`;
  const fmtType = `${S.teams.length} teams · ${S.slots.includes('SUPER_FLEX') ? 'Superflex' : '1QB'} · ${S.scoring.rec === 1 ? 'PPR' : S.scoring.rec === 0.5 ? 'Half PPR' : 'Standard'}${S.medianGame ? ' · median game' : ''} · ${S.settings.type === 2 ? 'Dynasty' : S.settings.type === 1 ? 'Keeper' : 'Redraft'}`;
  $('#brand').innerHTML = `${av}<div><div class="eyebrow">Dynasty League Hub</div><h1>${esc(S.name)}</h1><div class="sub">${esc(status)} · ${esc(fmtType)}</div></div>`;
  $('#season-select').innerHTML = ctx.seasons.map((s) => `<option value="${s.id}" ${s.id === S.id ? 'selected' : ''}>${s.season}</option>`).join('');
}

function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [view, ...rest] = h.split('/');
  return { view: views[view] ? view : 'standings', params: rest.map(decodeURIComponent) };
}

let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const { view, params } = parseRoute();
  renderNav(view);
  const el = $('#content');
  el.innerHTML = '<div class="loading"><span class="spinner"></span>Loading…</div>';
  try {
    const out = await views[view](ctx, ...params);
    if (seq !== renderSeq) return;
    el.innerHTML = typeof out === 'string' ? out : out.html;
    if (out && out.mount) out.mount(el);
    document.title = `${NAV.find((n) => n[0] === (view === 'team' ? 'teams' : view))?.[1] || ''} · ${ctx.S.name}`;
  } catch (err) {
    console.error(err);
    if (seq === renderSeq) el.innerHTML = `<div class="card error"><h2>Something went wrong</h2><p>${esc(err.message)}</p><p class="muted">Sleeper's API may be busy. Try Refresh.</p></div>`;
  }
}

async function selectSeason(id) {
  ctx.seasonId = id;
  sessionStorage.setItem('hw-season', id);
  ctx.S = await loadSeason(id);
  renderHeader();
}

// ---- player modal ----
async function openPlayer(pid) {
  const dlg = $('#player-dialog');
  const p = ctx.players[pid] || { id: pid, name: pid, pos: '?' };
  const S = ctx.S;
  const owner = ctx.ownerOf(pid);
  const nick = owner?.nicks?.[pid];
  dlg.querySelector('.dlg-body').innerHTML = `<div class="loading"><span class="spinner"></span>Loading ${esc(p.name)}…</div>`;
  if (!dlg.open) dlg.showModal();
  const [weeks, ss] = await Promise.all([loadPlayerWeeks(pid, S), loadSeasonStats(S)]);
  const st = ss[pid];
  const pts = weeks.map((w) => w.pts);
  const bio = [p.age && `${p.age} yrs`, p.exp != null && (p.exp === 0 ? 'Rookie' : `${p.exp} yr exp`), p.college, p.num && `#${p.num}`].filter(Boolean).join(' · ');
  const chart = weeks.length ? lineChart({ series: [{ name: 'Fantasy pts', color: 'var(--s1)', values: weeks.map((w) => ({ x: w.week, y: w.stats.gp ? w.pts : null, label: `${fmt1(w.pts)} vs ${w.opp || '—'}` })) }], xs: weeks.map((w) => w.week), xLabel: (x) => `W${x}`, height: 200, yMin: Math.min(0, ...pts) }) : '<p class="muted">No games this season.</p>';
  const statKeys = p.pos === 'QB' ? [['pass_yd', 'Pass yd'], ['pass_td', 'Pass TD'], ['pass_int', 'INT'], ['rush_yd', 'Rush yd'], ['rush_td', 'Rush TD']] : [['rec', 'Rec'], ['rec_tgt', 'Tgt'], ['rec_yd', 'Rec yd'], ['rec_td', 'Rec TD'], ['rush_att', 'Att'], ['rush_yd', 'Rush yd'], ['rush_td', 'Rush TD']];
  const rows = weeks.map((w) => `<tr><td>W${w.week}</td><td>${esc(w.opp || '—')}</td>${statKeys.map(([k]) => `<td class="num">${w.stats[k] != null ? Math.round(w.stats[k] * 10) / 10 : '–'}</td>`).join('')}<td class="num"><b>${w.stats.gp ? fmt1(w.pts) : '<span class="muted">DNP</span>'}</b></td></tr>`).join('');
  dlg.querySelector('.dlg-body').innerHTML = `
    <div class="pm-head"><img class="pm-hs" src="${headshot(pid)}" alt="" onerror="this.style.visibility='hidden'"><div>
      <h2>${esc(p.name)} ${p.inj ? `<span class="inj">${esc(p.inj)}</span>` : ''}</h2>
      <div class="muted">${posBadge(p.pos)} ${esc(p.team || 'Free agent')}${bio ? ` · ${esc(bio)}` : ''}</div>
      <div class="pm-owner">${owner ? `Rostered by ${teamChip(owner)}${nick ? ` as <i>“${esc(nick)}”</i>` : ''}` : '<span class="tag">Free agent</span>'}</div>
    </div></div>
    <div class="tiles small">
      <div class="tile"><div class="tile-k">${S.season} points</div><div class="tile-v">${fmt1(st?.pts ?? 0)}</div></div>
      <div class="tile"><div class="tile-k">Per game</div><div class="tile-v">${fmt1(st?.ppg ?? mean(pts))}</div></div>
      <div class="tile"><div class="tile-k">Games</div><div class="tile-v">${st?.gp ?? weeks.length}</div></div>
      <div class="tile"><div class="tile-k">Pos rank</div><div class="tile-v">${st?.posRank ? `${esc(p.pos)}${st.posRank}` : '–'}</div></div>
    </div>
    <h3>Weekly fantasy points (league scoring)</h3>${chart}
    ${weeks.length ? `<div class="table-wrap"><table class="data compact"><thead><tr><th>Wk</th><th>Opp</th>${statKeys.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">Pts</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}`;
}

// ---- boot ----
async function boot() {
  initTooltips();
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-player]');
    if (b) { e.preventDefault(); openPlayer(b.dataset.player).catch((err) => console.error(err)); }
  });
  $('#player-dialog').addEventListener('click', (e) => { if (e.target.matches('dialog') || e.target.closest('.dlg-close')) e.currentTarget.close(); });
  $('#season-select').addEventListener('change', async (e) => { await selectSeason(e.target.value); render(); });
  $('#refresh').addEventListener('click', async () => {
    clearCache(); clearSeasonCache(); ctx.simCache.clear(); ctx.weekCache.clear();
    $('#refresh').classList.add('spinning');
    await selectSeason(ctx.seasonId);
    await render();
    $('#refresh').classList.remove('spinning');
    $('#updated').textContent = `Live from Sleeper · refreshed ${new Date().toLocaleTimeString()}`;
  });

  try {
    const [{ seasons }, players] = await Promise.all([discoverSeasons(), getPlayers()]);
    ctx.seasons = seasons;
    ctx.players = players;
    const saved = sessionStorage.getItem('hw-season');
    await selectSeason(seasons.some((s) => s.id === saved) ? saved : seasons[0].id);
    $('#updated').textContent = `Live from Sleeper · loaded ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    console.error(err);
    $('#content').innerHTML = `<div class="card error"><h2>Couldn't reach Sleeper</h2><p>${esc(err.message)}</p></div>`;
    return;
  }
  window.addEventListener('hashchange', () => { const d = $('#player-dialog'); if (d.open) d.close(); render(); window.scrollTo({ top: 0 }); });
  render();
}

boot();
