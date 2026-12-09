import { CONFIG } from './config.js';
import { clearCache, getPlayers } from './api.js';
import { discoverSeasons, loadSeason, clearSeasonCache, loadPlayerWeeks, loadSeasonStats } from './data.js';
import { computeSeason, projectWeek, projectFutureWeek } from './analytics.js';
import { simulate } from './sim.js';
import { runWeek, makeFeed, DEFAULT_TRIALS } from './weeksim.js';
import { initTooltips, lineChart } from './charts.js';
import { esc, fmt1, headshot, posBadge, teamChip, mean } from './util.js';
import { openMatchup } from './views/matchup.js';
import { views, NAV, TITLES, HOME, TABBED } from './views/index.js';

const $ = (s) => document.querySelector(s);
const ctx = { seasons: [], seasonId: null, S: null, A: null, players: null, simCache: new Map(), weekCache: new Map(), wsCache: new Map(), wsFeed: new Map(), wsTrials: DEFAULT_TRIALS };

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
    const base = w === S.curWeek ? projectWeek(S, ctx.players, A, w) : projectFutureWeek(S, ctx.players, A, w);
    // Team averages, spreads and scores come from simulated NFL games; the
    // projection-based numbers stay only as a fallback if a week cannot be simulated.
    const p = (async () => {
      const out = await base;
      if (!S.isCurrent || w <= S.completed) return out;
      try {
        const ws = await ctx.weekSim(w, { S });
        if (!ws.empty) for (const x of ws.teams) { const o = (out[x.rid] ||= {}); o.mean = x.mean; o.sd = x.sd; o.score = x.score; o.pMed = x.pMed; o.sim = true; }
      } catch (e) { console.warn(`Week ${w} simulation failed; using projections instead`, e); }
      return out;
    })();
    ctx.weekCache.set(key, p);
    p.catch(() => ctx.weekCache.delete(key));
  }
  return ctx.weekCache.get(key);
};
// Play-by-play simulation of one week (shared by Matchups, Standings, Playoffs and Weekly Simulation).
ctx.weekSim = (w, { S = ctx.S, force = false, trials, onProgress, variant = '' } = {}) => {
  const key = `${S.id}:${w}${variant ? `:${variant}` : ''}`;
  // every week of a season has to use the same number of simulations (simulation i continues simulation i)
  if (trials && trials !== ctx.wsTrials) {
    ctx.wsTrials = trials;
    for (const k of [...ctx.wsCache.keys()]) if (k.startsWith(`${S.id}:`)) ctx.wsCache.delete(k);
    for (const k of [...ctx.weekCache.keys()]) if (k.startsWith(`pw:${S.id}:`)) ctx.weekCache.delete(k);
    for (const k of [...ctx.simCache.keys()]) if (String(k).startsWith(`${S.id}|`)) ctx.simCache.delete(k);
  }
  if (force || !ctx.wsCache.has(key)) {
    // a week still to be played continues from the week before it
    const first = S.curWeek || S.completed + 1;
    const pKey = `${S.id}:${w - 1}${variant ? `:${variant}` : ''}`;
    const po = /^po(\d*)/.exec(variant); // a replay of a finished season's playoffs, starting at Week po[1] (default: their first week)
    const prior = (po ? w > (Number(po[1]) || S.pws) : S.isCurrent && w > first && w > S.completed + 1) ? ctx.weekSim(w - 1, { S, variant }) : null;
    const feed = makeFeed(), priorFeed = prior ? ctx.wsFeed.get(pKey) || null : null;
    ctx.wsFeed.set(key, feed);
    const note = document.querySelector('#content .loading');
    if (note && !onProgress) note.lastChild.textContent = 'Simulating NFL games play by play…';
    const p = runWeek(ctx, S, w, { trials: ctx.wsTrials, force, seed: force ? (Math.random() * 2 ** 32) >>> 0 : undefined, onProgress, variant, prior, feed, priorFeed });
    p.then(() => feed.close(), () => feed.close());
    ctx.wsCache.set(key, p);
    p.catch(() => { if (ctx.wsCache.get(key) === p) ctx.wsCache.delete(key); });
    if (force) {
      for (const k of [...ctx.simCache.keys()]) if (String(k).startsWith(`${S.id}|`)) ctx.simCache.delete(k);
      // later weeks continued from the run that was just replaced
      for (let x = w; x <= S.lastWeek; x++) { ctx.weekCache.delete(`pw:${S.id}:${x}`); if (x > w) ctx.wsCache.delete(`${S.id}:${x}${variant ? `:${variant}` : ''}`); }
    }
  }
  return ctx.wsCache.get(key);
};
// Season simulation: every remaining week's NFL games are simulated (in parallel), then whole
// seasons ("worlds") are replayed from those games. variant picks the injury level of the weekly
// simulations ('' normal, 'healthy', 'heavy'); mode is passed to simulate().
// A finished season cannot be simulated forward, but its playoffs can be replayed from the state
// at the start of the playoffs (ctx.canReplay): the weekly runs then use the 'po' variants.
// from: replay a finished season's playoffs knowing the real results through that week (default: the
// last regular-season week, i.e. from the start of the playoffs)
ctx.sim = (S = ctx.S, { variant = '', mode = 'worlds', from = null } = {}) => {
  const key = `${S.id}|${variant}|${mode}|${from ?? ''}`;
  if (!ctx.simCache.has(key)) {
    const p = (async () => {
      const A = ctx.analytics(S), replay = !ctx.canSim(S) && ctx.canReplay(S);
      const known = replay ? Math.min(S.lastWeek - 1, Math.max(S.regEnd, from ?? S.regEnd)) : null, po = replay ? `po${known + 1 === S.pws ? '' : known + 1}` : '';
      const wsVariant = replay ? `${po}${variant ? `:${variant}` : ''}` : variant;
      const dists = {}, weeks = [];
      for (let w = (replay ? known : S.completed) + 1; w <= S.lastWeek; w++) weeks.push(w);
      await Promise.all(weeks.map(async (w) => {
        const base = replay ? {} : await ctx.projectWeek(w, S);
        if (!wsVariant) { dists[w] = base; return; }
        const ws = await ctx.weekSim(w, { S, variant: wsVariant }), d = {};
        for (const [rid, o] of Object.entries(base)) d[rid] = { ...o };
        if (!ws.empty) for (const x of ws.teams) Object.assign((d[x.rid] ||= {}), { mean: x.mean, sd: x.sd, score: x.score, pMed: x.pMed, sim: true });
        dists[w] = d;
      }));
      await new Promise((r) => setTimeout(r, 0));
      const out = simulate(S, A, dists, { trials: CONFIG.simTrials, mode, from: known });
      return Object.assign(out, { dists, weeks, variant, wsVariant: po, replayFrom: known });
    })();
    ctx.simCache.set(key, p);
    p.catch(() => ctx.simCache.delete(key));
  }
  return ctx.simCache.get(key);
};
// Replay the same worlds with some teams' weekly scores swapped out (lineup what-ifs).
ctx.resim = async (S, over) => {
  const base = await ctx.sim(S), dists = {};
  for (const w of base.weeks) { dists[w] = { ...base.dists[w] }; for (const [rid, score] of Object.entries(over[w] || {})) dists[w][rid] = { ...dists[w][rid], score }; }
  return simulate(S, ctx.analytics(S), dists, { trials: CONFIG.simTrials, from: base.replayFrom });
};
ctx.canSim = (S = ctx.S) => !S.complete && S.completed < S.lastWeek && S.completed > 0;
// a finished season whose bracket is known
ctx.canReplay = (S = ctx.S) => !!S.complete && S.lastWeek >= S.pws && (S.winners || []).some((m) => m.t1 || m.t2);
ctx.canWorlds = (S = ctx.S) => ctx.canSim(S) || ctx.canReplay(S);
ctx.team = (rid, S = ctx.S) => S.teamById.get(Number(rid));
ctx.ownerOf = (pid, S = ctx.S) => S.teams.find((t) => t.players.includes(pid));

// ---- shell ----
function renderNav(view) {
  const active = view;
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
  return { view: views[view] ? view : HOME, params: rest.map(decodeURIComponent) };
}

let renderSeq = 0;
async function render(keep = false) {
  const seq = ++renderSeq;
  const { view, params } = parseRoute();
  renderNav(view);
  const el = $('#content');
  if (keep !== true) el.innerHTML = '<div class="loading"><span class="spinner"></span>Loading…</div>';
  try {
    const out = await views[view](ctx, ...params);
    if (seq !== renderSeq) return;
    el.innerHTML = typeof out === 'string' ? out : out.html;
    if (out && out.mount) out.mount(el);
    document.title = `${TITLES[view] || ''} · ${ctx.S.name}`;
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
  // any element carrying data-matchup="week:rosterA:rosterB" opens that matchup (links and buttons inside it keep working)
  const matchupOf = (e) => { const el = e.target.closest('[data-matchup]'); if (!el || e.target.closest('a, button, select, input, label, summary')) return null; const [w, a, b] = el.dataset.matchup.split(':').map(Number); return w && a && b ? { w, a, b } : null; };
  document.addEventListener('click', (e) => { const m = matchupOf(e); if (m) openMatchup(ctx, m).catch((err) => console.error(err)); });
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-matchup]')) { e.preventDefault(); openMatchup(ctx, matchupOf(e)).catch((err) => console.error(err)); } });
  window.addEventListener('hashchange', () => document.querySelectorAll('#matchup-dialog[open], #field-dialog[open]').forEach((d) => d.close()));
  $('#player-dialog').addEventListener('click', (e) => { if (e.target.matches('dialog') || e.target.closest('.dlg-close')) e.currentTarget.close(); });
  $('#season-select').addEventListener('change', async (e) => { await selectSeason(e.target.value); render(); });
  $('#refresh').addEventListener('click', async () => {
    clearCache(); clearSeasonCache(); ctx.simCache.clear(); ctx.weekCache.clear(); ctx.wsCache.clear();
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
  let lastKey = '';
  const routeKey = () => { const { view, params } = parseRoute(); return TABBED.has(view) ? `${view}/${params[0] || ''}` : `${view}/${params.join('/')}`; };
  lastKey = routeKey();
  window.addEventListener('hashchange', () => {
    const d = $('#player-dialog'); if (d.open) d.close();
    const k = routeKey(), same = k === lastKey; lastKey = k;
    render(same);
    if (!same) window.scrollTo({ top: 0 });
  });
  render();
}

boot();
