#!/usr/bin/env node
// Penalty luck. Reads every play of a season from ESPN's play-by-play, finds the plays a flag wiped
// out ("No Play", or a touchdown "NULLIFIED by Penalty"), prices what each would have been worth in
// this league's scoring, and adds it up by player and by the fantasy team that started him that week.
//
//   node tools/penalties.mjs [--season 2026]
// Writes data/penalties/<season>.json, which Analytics > Penalty luck shows.
// Finished games are cached (slimmed) in tools/.cache (safe to delete).
//
// What counts:
//   - a completed pass or a run that was wiped out: the yards, the catch and the touchdown
//   - a touchdown wiped by a foul at a spot downfield (the play stands up to the foul): the
//     touchdown and the yards past the foul
//   - an interception wiped out counts the other way, as points given back
// What does not: yards a runner gained past a spot foul when there was no touchdown (the play
// description only records the yards that stood), pass-interference yards, sacks, fumbles.
// The add-back is generous: it assumes everything after the flag would have happened anyway.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CONFIG } from '../js/config.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CACHE = path.join(ROOT, 'tools', '.cache');
fs.mkdirSync(CACHE, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEASON = String(arg('season', '2026'));
const SLEEPER = 'https://api.sleeper.app', ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

async function get(url) {
  for (let tries = 0; ; tries++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${r.status}`); return await r.json(); }
    catch (e) { if (tries === 3) throw new Error(`${url.slice(0, 100)}: ${e.message || e}`); await new Promise((res) => setTimeout(res, 800 * (tries + 1))); }
  }
}
const pool = async (items, n, f) => { let k = 0; await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) await f(items[k++]); })); };
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;

// ---------- reading a play description ----------
const TEAM = { WSH: 'WAS', LA: 'LAR', BLT: 'BAL', HST: 'HOU', CLV: 'CLE', ARZ: 'ARI', JAC: 'JAX' };
const tm = (a) => TEAM[a] || a;
const NAME = String.raw`[A-Z][a-zA-Z]*\.\s?(?:St\.\s?)?[A-Z][A-Za-z'\-]+(?: (?:Jr|Sr|II|III|IV|V)\b\.?)?`;
const RUSH = 'left end|left tackle|left guard|up the middle|right guard|right tackle|right end|scrambles|kneels|sneaks|rushes|runs';
const rePass = new RegExp(String.raw`(${NAME}) pass (?:(?:short|deep) )?(?:(?:left|middle|right) )?to (${NAME})`);
const reInc = new RegExp(String.raw`(${NAME}) pass incomplete(?: (?:short|deep))?(?: (?:left|middle|right))?(?: to (${NAME}))?`);
const reInt = new RegExp(String.raw`(${NAME}) pass .*?intended for (${NAME}) INTERCEPTED`);
const reRush = new RegExp(String.raw`(${NAME}) (?:${RUSH})\b`);
const yardsOf = (s) => { const m = s.match(/ for (-?\d+) yards?/); return m ? +m[1] : / for no gain/.test(s) ? 0 : null; };
// what happened on the field before any flag: a completed pass, a run, an incompletion or an interception
export function parsePlay(text) {
  let t = text; const k = t.lastIndexOf('REVERSED.'); if (k >= 0) t = t.slice(k + 9);
  let pre = t.split(/PENALTY on|Penalty on/)[0];
  if (/punts|kicks \d+ yards|field goal is|Field Goal/.test(pre.split('TWO-POINT')[0].split(/extra point/)[0]) && !/TOUCHDOWN/.test(pre)) return null;
  pre = pre.split('TWO-POINT')[0].split(/[A-Z][a-zA-Z]*\.[A-Za-z]+ extra point/)[0];
  const fum = /FUMBLES/.test(pre), td = /TOUCHDOWN/.test(pre) && !/Lateral/.test(pre) && !fum;
  let m;
  if ((m = pre.match(reInt))) return { kind: 'int', passer: m[1], target: m[2] };
  if ((m = pre.match(reInc))) return { kind: 'inc', passer: m[1], target: m[2] || null };
  if ((m = pre.match(rePass))) { const yd = yardsOf(pre.slice(m.index + m[0].length)); return yd == null ? null : { kind: 'pass', passer: m[1], receiver: m[2], yd, td }; }
  if (/ sacked/.test(pre)) return null;
  if ((m = pre.match(reRush))) { const yd = yardsOf(pre.slice(m.index + m[0].length)); return yd == null ? null : { kind: 'rush', rusher: m[1], yd, td }; }
  return null;
}

// ---------- the season's NFL games ----------
const games = [];
for (let w = 1; w <= 18; w++) {
  const sb = await get(`${ESPN}/scoreboard?dates=${SEASON}&seasontype=2&week=${w}`);
  for (const ev of sb.events || []) games.push({ id: ev.id, week: w, name: ev.shortName, final: ev.status?.type?.name === 'STATUS_FINAL' });
}
const weeksAll = [...new Set(games.map((g) => g.week))].sort((a, b) => a - b);
let through = 0;
for (const w of weeksAll) { if (games.filter((g) => g.week === w).every((g) => g.final)) through = w; else break; }
if (!through) { console.log(`${SEASON}: no finished weeks yet. Nothing to do.`); process.exit(0); }
const done = games.filter((g) => g.week <= through);
// keep only what is needed from each game's play-by-play
const gameFile = (id) => path.join(CACHE, `pen_${id}.json`);
await pool(done, 8, async (g) => {
  if (fs.existsSync(gameFile(g.id))) return;
  const j = await get(`${ESPN}/summary?event=${g.id}`);
  const drives = (j.drives?.previous || []).map((d) => ({ id: d.id, team: d.team?.abbreviation || null, result: d.displayResult || d.result || '', plays: (d.plays || []).map((p) => ({ t: p.text || '', y: p.type?.text || '', q: p.period?.number || 0, c: p.clock?.displayValue || '' })) }));
  fs.writeFileSync(gameFile(g.id), JSON.stringify(drives));
});
const plays = [];
for (const g of done) for (const d of JSON.parse(fs.readFileSync(gameFile(g.id), 'utf8'))) d.plays.forEach((p, seq) => {
  if (!p.t) return;
  const noPlay = /No Play/i.test(p.t), nullTd = /NULLIFIED/i.test(p.t);
  const pens = [...p.t.matchAll(/(?:PENALTY|Penalty) on ([A-Z]{2,3})(?:-([^,]+))?, ([^,]+),(?: (\d+) yards?,)?[^.]*/g)].map((m) => ({ team: tm(m[1]), who: m[2] || null, foul: m[3].trim(), yds: m[4] ? +m[4] : null, declined: /declined/.test(m[0]), offsetting: /offsetting/.test(m[0]) }));
  plays.push({ game: g.id, gname: g.name, week: g.week, off: tm(d.team), text: p.t, type: p.y, q: p.q, clock: p.c, noPlay, nullTd, act: parsePlay(p.t), pens, drive: d.id, driveResult: d.result, seq });
});

// ---------- the league that season ----------
let league = await get(`${SLEEPER}/v1/league/${CONFIG.rootLeagueId}`);
while (league && String(league.season) !== SEASON && league.previous_league_id && league.previous_league_id !== '0') league = await get(`${SLEEPER}/v1/league/${league.previous_league_id}`);
if (!league || String(league.season) !== SEASON) { console.error(`No league found for ${SEASON}.`); process.exit(1); }
const SC = league.scoring_settings, LID = league.league_id, pws = league.settings?.playoff_week_start || 15;
const lastScored = Math.min(through, league.settings?.last_scored_leg || 17, 17);
const [rosters, winners, losers] = await Promise.all([get(`${SLEEPER}/v1/league/${LID}/rosters`), get(`${SLEEPER}/v1/league/${LID}/winners_bracket`).catch(() => []), get(`${SLEEPER}/v1/league/${LID}/losers_bracket`).catch(() => [])]);
const stats = {}, matchups = {};
const POSQ = 'position[]=QB&position[]=RB&position[]=WR&position[]=TE';
await pool(weeksAll.filter((w) => w <= through), 4, async (w) => {
  stats[w] = await get(`${SLEEPER}/stats/nfl/${SEASON}/${w}?season_type=regular&${POSQ}`);
  matchups[w] = w <= lastScored ? ((await get(`${SLEEPER}/v1/league/${LID}/matchups/${w}`)) || []).filter((m) => m.starters && m.points > 0) : [];
});

// ---------- who is who: Sleeper's weekly stat rows say which team each player suited up for ----------
const norm = (s) => s.toLowerCase().replace(/ (jr|sr|ii|iii|iv|v)\.?$/, '').replace(/[^a-z]/g, '');
const idx = new Map(), info = new Map(), actual = new Map();
for (const w of Object.keys(stats).map(Number).sort((a, b) => a - b)) for (const r of stats[w] || []) {
  const pl = r.player || {}; if (!r.team || !pl.last_name) continue;
  const pos = (pl.fantasy_positions || [pl.position])[0];
  info.set(r.player_id, { name: `${pl.first_name} ${pl.last_name}`, pos, team: r.team });
  actual.set(`${w}|${r.player_id}`, r.stats || {});
  const k = `${w}|${r.team}|${norm(pl.last_name)}`;
  (idx.get(k) || idx.set(k, []).get(k)).push({ id: r.player_id, first: (pl.first_name || '').toLowerCase().replace(/[^a-z]/g, ''), pos, snp: r.stats?.off_snp || 0 });
}
const split = (tag) => (tag || '').match(/^([A-Za-z]+)\.\s?(.*)$/);
function who(w, team, tag, role) {
  const m = split(tag); if (!m) return null;
  const fi = m[1].toLowerCase(), c = (idx.get(`${w}|${team}|${norm(m[2])}`) || []).filter((x) => x.first[0] === fi[0]);
  if (!c.length) return null;
  const exact = c.filter((x) => x.first.startsWith(fi)), list = exact.length ? exact : c;
  const pref = role === 'pass' ? ['QB'] : role === 'rec' ? ['WR', 'TE', 'RB'] : ['RB', 'QB', 'WR', 'TE'];
  const rank = (x) => (pref.indexOf(x.pos) < 0 ? 9 : pref.indexOf(x.pos));
  return list.slice().sort((a, b) => rank(a) - rank(b) || b.snp - a.snp)[0].id;
}
// ESPN sometimes files a drive under the wrong team: if the ball carrier is not on it but is on the other team, switch
const gTeams = new Map(); for (const p of plays) if (p.off) (gTeams.get(p.game) || gTeams.set(p.game, new Set()).get(p.game)).add(p.off);
for (const p of plays) {
  const tag = p.act && (p.act.passer || p.act.rusher); if (!tag || who(p.week, p.off, tag)) continue;
  const other = [...(gTeams.get(p.game) || [])].find((t) => t !== p.off && who(p.week, t, tag)); if (other) p.off = other;
}

// ---------- check: do the plays that counted rebuild the real box score? ----------
const got = new Map();
const add = (w, id, k, v) => { if (!id) return; const key = `${w}|${id}`, o = got.get(key) || got.set(key, {}).get(key); o[k] = (o[k] || 0) + v; };
for (const p of plays) {
  if (p.noPlay || p.nullTd || !p.act) continue; const a = p.act;
  if (a.kind === 'pass') { const r = who(p.week, p.off, a.receiver, 'rec'); add(p.week, r, 'rec', 1); add(p.week, r, 'rec_yd', a.yd); }
  if (a.kind === 'rush') add(p.week, who(p.week, p.off, a.rusher, 'rush'), 'rush_yd', a.yd);
}
const check = {};
for (const k of ['rec', 'rec_yd', 'rush_yd']) {
  let n = 0, same = 0;
  for (const [key, st] of actual) { const a = st[k] || 0, g = (got.get(key) || {})[k] || 0; if (!a && !g) continue; n++; if (Math.abs(a - g) < 0.5) same++; }
  check[k] = n ? Math.round((same / n) * 1000) / 1000 : null;
}

// ---------- the plays a flag wiped out ----------
const pts = (st) => (st.pass_yd || 0) * (SC.pass_yd || 0) + (st.pass_td || 0) * (SC.pass_td || 0) + (st.pass_int || 0) * (SC.pass_int || 0) + (st.rec || 0) * (SC.rec || 0) + (st.rec_yd || 0) * (SC.rec_yd || 0) + (st.rec_td || 0) * (SC.rec_td || 0) + (st.rush_yd || 0) * (SC.rush_yd || 0) + (st.rush_td || 0) * (SC.rush_td || 0);
// yards from the spot of the foul to the goal line
const spotToGoal = (p) => { const m = p.text.match(/enforced at (?:([A-Z]{2,3}) )?(\d+)/); if (!m) return null; if (!m[1]) return 50; return tm(m[1]) === p.off ? 100 - +m[2] : +m[2]; };
const byDrive = new Map(); for (const p of plays) (byDrive.get(p.drive) || byDrive.set(p.drive, []).get(p.drive)).push(p);
const recs = [], dpi = new Map();
for (const p of plays) {
  if (!(p.noPlay || p.nullTd) || !p.act) continue; const a = p.act;
  const live = p.pens.filter((x) => !x.declined);
  const side = live.some((x) => x.offsetting) ? 'offsetting' : live.some((x) => x.team === p.off) ? 'own' : 'defense';
  // a touchdown wiped by a foul downfield stands up to the foul; an illegal forward pass wipes the whole pass
  const partial = !p.noPlay && !/Illegal Forward Pass/.test(p.text);
  let drive = null;
  if (a.td) {
    const later = (byDrive.get(p.drive) || []).filter((x) => x.seq > p.seq && !x.noPlay && !x.nullTd && /(Passing|Rushing) Touchdown/.test(x.type));
    const scorer = split(a.receiver || a.rusher)?.[2];
    drive = later.some((x) => scorer && x.text.split(/extra point|TWO-POINT|\(.* Kick\)/)[0].includes(scorer)) ? 'same' : later.length || p.driveResult === 'Touchdown' ? 'td' : 'none';
  }
  const base = { week: p.week, game: p.gname, team: p.off, side, foul: live.map((x) => x.foul).join(' + '), by: live.map((x) => x.who || x.team).join(', '), td: !!a.td, drive, text: p.text };
  const push = (tag, role, st, yd) => { const pid = who(p.week, p.off, tag, role); if (pid) recs.push({ ...base, pid, role, yd, len: a.yd ?? yd, pts: r2(pts(st)) }); };
  if (a.kind === 'pass' || a.kind === 'rush') {
    const yd = partial ? spotToGoal(p) : a.yd; if (yd == null) continue;
    if (a.kind === 'pass') { push(a.passer, 'pass', { pass_yd: yd, pass_td: a.td ? 1 : 0 }, yd); push(a.receiver, 'rec', { rec: partial ? 0 : 1, rec_yd: yd, rec_td: a.td ? 1 : 0 }, yd); }
    else push(a.rusher, 'rush', { rush_yd: yd, rush_td: a.td ? 1 : 0 }, yd);
  } else if (a.kind === 'int') push(a.passer, 'pass', { pass_int: 1 }, 0);
  else if (a.kind === 'inc' && a.target && side === 'defense') {
    const f = live.find((x) => /Pass Interference/.test(x.foul)), pid = f && who(p.week, p.off, a.target, 'rec');
    if (pid) { const o = dpi.get(pid) || dpi.set(pid, { pid, n: 0, yd: 0 }).get(pid); o.n++; o.yd += f.yds || 0; }
  }
}

// ---------- players ----------
const P = new Map();
for (const r of recs) {
  const o = P.get(r.pid) || P.set(r.pid, { pid: r.pid, ...info.get(r.pid), lost: 0, saved: 0, n: 0, td: 0, tdKept: 0 }).get(r.pid);
  if (r.pts > 0) { o.lost += r.pts; o.n++; } else o.saved -= r.pts;
  if (r.td) { o.td++; if (r.drive === 'same') o.tdKept++; }
}
const lostRecs = recs.filter((r) => r.pts > 0);

// ---------- fantasy teams: what flags took from the players each team started ----------
const T = new Map(rosters.map((r) => [r.roster_id, { rid: r.roster_id, oid: r.owner_id, lost: 0, saved: 0, bench: 0, opp: 0, tds: 0, by: {}, worst: null }]));
const starterOf = new Map(), flips = [];
const roundOf = (w, a, b) => {
  const hit = (br) => (br || []).find((m) => pws + m.r - 1 === w && [m.t1, m.t2].includes(a) && [m.t1, m.t2].includes(b));
  const m = hit(winners); if (m) return !m.p || m.p === 1 ? 'playoff' : 'placement';
  return hit(losers) ? 'consolation' : w >= pws ? 'consolation' : '';
};
for (const w of Object.keys(matchups).map(Number).sort((a, b) => a - b)) {
  const wk = recs.filter((r) => r.week === w);
  const rows = matchups[w].map((m) => {
    const st = new Set(m.starters), all = new Set(m.players || []);
    for (const pid of st) starterOf.set(`${w}|${pid}`, m.roster_id);
    const s = wk.filter((r) => st.has(r.pid)), lost = s.filter((r) => r.pts > 0).reduce((x, r) => x + r.pts, 0), saved = -s.filter((r) => r.pts < 0).reduce((x, r) => x + r.pts, 0);
    return { rid: m.roster_id, mid: m.matchup_id, pts: m.points, lost, saved, bench: wk.filter((r) => all.has(r.pid) && !st.has(r.pid) && r.pts > 0).reduce((x, r) => x + r.pts, 0), recs: s };
  });
  for (const r of rows) {
    const o = T.get(r.rid); if (!o) continue;
    o.lost += r.lost; o.saved += r.saved; o.bench += r.bench; o.tds += r.recs.filter((x) => x.td && x.role !== 'pass').length;
    for (const x of r.recs) if (x.pts > 0) o.by[x.pid] = (o.by[x.pid] || 0) + x.pts;
    if (!o.worst || r.lost > o.worst.lost) o.worst = { w, lost: r1(r.lost) };
  }
  const pairs = new Map(); for (const r of rows) if (r.mid) (pairs.get(r.mid) || pairs.set(r.mid, []).get(r.mid)).push(r);
  for (const pr of pairs.values()) {
    if (pr.length !== 2) continue; const [a, b] = pr;
    if (T.get(a.rid)) T.get(a.rid).opp += b.lost - b.saved; if (T.get(b.rid)) T.get(b.rid).opp += a.lost - a.saved;
    const adjA = a.pts + a.lost - a.saved, adjB = b.pts + b.lost - b.saved;
    if ((a.pts - b.pts) * (adjA - adjB) >= 0) continue;
    const [win, lose] = a.pts > b.pts ? [a, b] : [b, a], tops = {};
    for (const x of lose.recs) if (x.pts > 0) tops[x.pid] = (tops[x.pid] || 0) + x.pts;
    flips.push({ w, lose: lose.rid, win: win.rid, lp: lose.pts, wp: win.pts, la: r2(lose.pts + lose.lost - lose.saved), wa: r2(win.pts + win.lost - win.saved), round: roundOf(w, a.rid, b.rid),
      top: Object.entries(tops).sort((x, y) => y[1] - x[1]).slice(0, 3).filter(([, v]) => v >= 1).map(([pid, v]) => ({ pid, name: info.get(pid).name, pts: r1(v) })) });
  }
}

// ---------- write ----------
const tdRecs = recs.filter((r) => r.td && r.role !== 'pass');
const fouls = {}, side = { own: 0, defense: 0, offsetting: 0 };
for (const r of lostRecs) { fouls[r.foul] = (fouls[r.foul] || 0) + r.pts; side[r.side] += r.pts; }
const result = {
  season: SEASON, through, fantasyThrough: lastScored, games: done.length, generated: new Date().toISOString().slice(0, 10),
  total: { pts: r1(lostRecs.reduce((a, r) => a + r.pts, 0)), plays: lostRecs.length, starters: r1([...T.values()].reduce((a, o) => a + o.lost, 0)), tds: tdRecs.length, tdDrive: tdRecs.filter((r) => r.drive !== 'none').length, tdSame: tdRecs.filter((r) => r.drive === 'same').length },
  side: { own: r1(side.own), defense: r1(side.defense), offsetting: r1(side.offsetting) },
  fouls: Object.entries(fouls).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([foul, v]) => ({ foul, pts: r1(v) })),
  teams: [...T.values()].map((o) => ({ rid: o.rid, oid: o.oid, lost: r1(o.lost), saved: r1(o.saved), bench: r1(o.bench), opp: r1(o.opp), tds: o.tds, worst: o.worst,
    top: Object.entries(o.by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([pid, v]) => ({ pid, name: info.get(pid).name, pts: r1(v) })) })),
  flips,
  players: [...P.values()].sort((a, b) => b.lost - a.lost).slice(0, 120).map((o) => ({ ...o, lost: r1(o.lost), saved: r1(o.saved) })),
  plays: lostRecs.filter((r) => r.role !== 'pass').sort((a, b) => b.pts - a.pts).slice(0, 25).map((r) => ({ w: r.week, game: r.game, pid: r.pid, name: info.get(r.pid).name, pos: info.get(r.pid).pos, pts: r1(r.pts), yd: r.len, td: r.td, foul: r.foul, by: r.by, side: r.side, drive: r.drive, rid: starterOf.get(`${r.week}|${r.pid}`) ?? null })),
  dpi: [...dpi.values()].sort((a, b) => b.yd - a.yd).slice(0, 8).map((o) => ({ ...o, name: info.get(o.pid).name })),
  check,
};
const out = path.join(ROOT, 'data', 'penalties', `${SEASON}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
// the date alone should not make a new commit
let prev = null; try { prev = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* none yet */ }
if (prev && JSON.stringify({ ...prev, generated: 0 }) === JSON.stringify({ ...result, generated: 0 })) { console.log(`${SEASON}: nothing changed (through Week ${through}).`); process.exit(0); }
fs.writeFileSync(out, JSON.stringify(result));
console.log(`${SEASON}: ${done.length} games through Week ${through}. Flags wiped ${result.total.pts} fantasy points (${result.total.starters} from league starters), ${result.total.tds} touchdowns called back, ${flips.length} matchups would flip.`);
console.log(`  box-score check (share of player-weeks rebuilt exactly): catches ${check.rec}, receiving yards ${check.rec_yd}, rushing yards ${check.rush_yd}`);
console.log(`  wrote ${path.relative(ROOT, out)}`);
