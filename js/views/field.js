// The field: one simulated NFL game played back on a football field, play by play.
// Opened from the NFL games on the Weekly Simulation page. The game is one more run of the same
// engine and tuning that produced the week's simulations (weeksim.js gameReplayer).
import { esc, fmt1, teamChip, posBadge } from '../util.js';
import { gameReplayer } from '../weeksim.js';

const FX = 60, YD = 6, W = 720, H = 300;        // end zones are 60 wide, 6 units per yard
const xOf = (abs) => FX + abs * YD;
// the visitor (index 1 in the engine) attacks left to right, the home team right to left
const absOf = (o, yl) => (o === 1 ? yl : 100 - yl);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Turn the engine's per-play records into what the field shows for each step. */
export function buildSteps(frames) {
  const steps = [];
  let drive = null, fresh = true, lastO = null, at = 50, y = H / 2;
  const nextSpot = (i) => {
    for (let j = i + 1; j < frames.length; j++) {
      const f = frames[j];
      if (f.kind === 'deftd') return { ret: true };
      if (f.yl != null) return { abs: absOf(f.o, f.yl) };
      if (f.kind === 'break' || f.kind === 'final') return {};
    }
    return {};
  };
  frames.forEach((f, i) => {
    const pos = f.yl != null;
    const text = pos ? f.text.slice(f.text.indexOf(': ') + 2) : f.text.replace(/^[—\s]+|[—\s]+$/g, '');
    const s = { i, kind: f.kind, text, q: f.q, t: f.t, s0: f.s0, s1: f.s1, o: lastO, from: at, to: at, y0: y, y1: y, arc: 0, flash: '', tone: '', pos };
    if (pos) {
      if (fresh || !drive || drive.o !== f.o) drive = { o: f.o, start: absOf(f.o, f.yl) };
      fresh = false; lastO = f.o;
      const from = absOf(f.o, f.yl), lane = H / 2 + (((i * 37) % 61) - 30) * 1.6;
      Object.assign(s, { o: f.o, from, to: from, down: f.down, dist: f.dist, goal: f.goal, yl: f.yl, fd: f.goal ? null : absOf(f.o, f.yl + f.dist), drive: drive.start });
      if (f.kind === 'play' || f.kind === 'kneel') {
        const pass = / to |incomplete|throws it away/.test(text) && !/sacked|scrambles/.test(text);
        s.to = absOf(f.o, clamp(f.yl + (f.gain || 0), 0, 100));
        if (pass) { s.arc = 1; s.y1 = lane; }
        if (f.inc) s.to = absOf(f.o, clamp(f.yl + 9, 0, 104));
        if (f.td) { s.to = absOf(f.o, 104); s.flash = 'TOUCHDOWN'; s.tone = 'sc'; fresh = true; }
        if (f.lost) { s.flash = 'FUMBLE'; s.tone = 'to'; fresh = true; }
        s.back = !!f.inc;
      } else if (f.kind === 'fg') {
        s.to = absOf(f.o, 108); s.arc = 2; s.y1 = H / 2; fresh = true;
        s.flash = f.good ? 'FIELD GOAL' : 'NO GOOD'; s.tone = f.good ? 'sc' : 'to';
      } else if (f.kind === 'punt' || f.kind === 'int') {
        const n = nextSpot(i);
        s.to = n.abs != null ? n.abs : n.ret ? absOf(f.o, -4) : absOf(f.o, clamp(f.yl + 40, 0, 100));
        s.arc = f.kind === 'punt' ? 2 : 1; s.y1 = lane; fresh = true;
        if (f.kind === 'int') { s.flash = 'INTERCEPTION'; s.tone = 'to'; }
      }
      at = s.back ? from : s.to; y = s.back ? s.y0 : s.y1;
    } else if (f.kind === 'deftd') {
      s.o = f.o; s.to = absOf(f.o, 104); s.flash = 'TOUCHDOWN'; s.tone = 'sc'; fresh = true; at = s.to; lastO = f.o;
    } else if (f.kind === 'downs') { s.flash = 'TURNOVER ON DOWNS'; s.tone = 'to'; fresh = true; }
    else if (f.kind === 'break') { fresh = true; s.tone = 'hd'; }
    else if (f.kind === 'final') s.tone = 'hd';
    else if (f.kind === 'inj') s.tone = 'to';
    steps.push(s);
  });
  return steps;
}

function fieldSvg(away, home) {
  let g = '';
  for (let k = 0; k < 10; k++) g += `<rect x="${xOf(k * 10)}" y="0" width="${10 * YD}" height="${H}" class="${k % 2 ? 'fld-s2' : 'fld-s1'}"/>`;
  for (let yd = 0; yd <= 100; yd += 5) g += `<line x1="${xOf(yd)}" x2="${xOf(yd)}" y1="0" y2="${H}" class="fld-yl${yd % 10 ? ' minor' : ''}"/>`;
  for (let yd = 1; yd < 100; yd++) if (yd % 5) g += `<path d="M${xOf(yd)} 96v8M${xOf(yd)} ${H - 104}v8" class="fld-hash"/>`;
  for (let yd = 10; yd <= 90; yd += 10) { const n = yd <= 50 ? yd : 100 - yd; g += `<text x="${xOf(yd)}" y="34" class="fld-num">${n}</text><text x="${xOf(yd)}" y="${H - 22}" class="fld-num">${n}</text>`; }
  return `<svg class="fld" viewBox="0 0 ${W} ${H}" role="img" aria-label="Football field showing the current play">
    <rect x="0" y="0" width="${FX}" height="${H}" class="fld-ez a"/><rect x="${W - FX}" y="0" width="${FX}" height="${H}" class="fld-ez h"/>
    ${g}
    <text transform="translate(${FX / 2 + 9} ${H / 2}) rotate(-90)" class="fld-ezt">${esc(away)}</text>
    <text transform="translate(${W - FX / 2 - 9} ${H / 2}) rotate(90)" class="fld-ezt">${esc(home)}</text>
    <rect class="fld-flashz" x="0" y="0" width="${FX}" height="${H}"/>
    <rect class="fld-drive" x="0" y="${H / 2 - 9}" width="0" height="18" rx="4"/>
    <line class="fld-los" y1="0" y2="${H}"/><line class="fld-fd" y1="0" y2="${H}"/>
    <g class="fld-bx"><g class="fld-by"><ellipse rx="9" ry="5.5" class="fld-ball"/><path d="M-4 0h8M-2 -2v4M0 -2v4M2 -2v4" class="fld-lace"/></g></g>
    <text x="${W / 2}" y="${H / 2 + 12}" class="fld-flash"></text>
  </svg>`;
}

const clock = (s) => `${s.q > 4 ? 'OT' : `Q${s.q}`} ${Math.max(0, Math.floor(s.t / 60))}:${String(Math.max(0, Math.floor(s.t % 60))).padStart(2, '0')}`;
const ordD = ['', '1st', '2nd', '3rd', '4th'];
const quant = (arr, p) => { const a = Float64Array.from(arr).sort(); return a[Math.floor(p * (a.length - 1))]; };

let live = null; // the one open playback

export function openField(ctx, res, gi) {
  let dlg = document.querySelector('#field-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'field-dialog'; dlg.setAttribute('aria-label', 'Simulated game');
    dlg.innerHTML = '<button class="dlg-close" aria-label="Close">✕</button><div class="dlg-body"></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('.dlg-close')) dlg.close(); });
    dlg.addEventListener('close', () => { live?.stop(); live = null; });
  }
  live?.stop();
  const G = res.W.games[gi], gs = res.gs[gi], rp = gameReplayer(res, gi), body = dlg.querySelector('.dlg-body');
  const side = { away: { abbr: G.away, arr: gs.a, cls: 'a' }, home: { abbr: G.home, arr: gs.h, cls: 'h' } };
  for (const s of Object.values(side)) Object.assign(s, { p10: quant(s.arr, 0.1), p90: quant(s.arr, 0.9), avg: s.arr.reduce((x, v) => x + v, 0) / s.arr.length });
  const starters = new Map(); for (const x of res.teams) for (const pid of x.lineup) if (pid) starters.set(pid, x.t);
  const rangeRow = (k) => { const s = side[k]; return `<tr><td><i class="fld-sw ${s.cls}"></i><b>${esc(s.abbr)}</b></td>
    <td class="num"><button class="btn fld-pick" data-side="${k}" data-p="10" data-v="${s.p10}" title="Watch a game where ${esc(s.abbr)} scores ${s.p10}">▶ ${s.p10}</button></td><td class="num">${fmt1(s.avg)}</td>
    <td class="num"><button class="btn fld-pick" data-side="${k}" data-p="90" data-v="${s.p90}" title="Watch a game where ${esc(s.abbr)} scores ${s.p90}">▶ ${s.p90}</button></td></tr>`; };
  body.innerHTML = `<div class="fld-top"><h2>${esc(G.away)} <span class="muted">at</span> ${esc(G.home)}</h2><span class="muted small" id="fld-sub"></span></div>
    <div class="fld-board">
      <div class="fld-team a"><i class="fld-poss"></i><b>${esc(G.away)}</b><span class="fld-pts" id="fld-sa">0</span></div>
      <div class="fld-mid"><b id="fld-clock">Q1 15:00</b><span id="fld-down" class="muted"></span></div>
      <div class="fld-team h"><span class="fld-pts" id="fld-sh">0</span><b>${esc(G.home)}</b><i class="fld-poss"></i></div>
    </div>
    ${fieldSvg(G.away, G.home)}
    <div class="fld-text" id="fld-text" aria-live="polite"></div>
    <div class="filters fld-ctl">
      <button class="btn primary" id="fld-play">Pause</button>
      <div class="seg" id="fld-speed">${[1, 2, 4].map((v) => `<button data-v="${v}" class="${v === 1 ? 'active' : ''}">${v}×</button>`).join('')}</div>
      <button class="btn" id="fld-prev" aria-label="Previous play">‹ Play</button><button class="btn" id="fld-next" aria-label="Next play">Play ›</button>
      <button class="btn" id="fld-end">Skip to end</button><button class="btn" id="fld-new">Another game</button>
      <span class="muted small" id="fld-n"></span>
    </div>
    <div class="fld-cols">
      <div><h3>How each team's score ranges</h3>
        <table class="data fld-range"><thead><tr><th>Team</th><th class="num" title="One simulation in ten ends with this score or lower">10th percentile</th><th class="num">Average</th><th class="num" title="One simulation in ten ends with this score or higher">90th percentile</th></tr></thead>
          <tbody>${rangeRow('away')}${rangeRow('home')}</tbody></table>
        <p class="muted small">Across the ${res.N.toLocaleString()} simulations of this game, one in ten ends with a team at or below its 10th-percentile score and one in ten at or above its 90th. Click a number to watch a game that ends with that score.</p>
        <div id="fld-box"></div></div>
      <div><h3>Play by play</h3><div class="ws-log fld-log" id="fld-log"></div></div>
    </div>`;
  const $ = (q) => body.querySelector(q);
  const svg = $('.fld'), bx = $('.fld-bx'), by = $('.fld-by'), los = $('.fld-los'), fdl = $('.fld-fd'), drv = $('.fld-drive'), flash = $('.fld-flash'), fz = $('.fld-flashz');
  let run, steps, idx = -1, playing = true, speed = 1, timers = [];
  const later = (fn, ms) => { timers.push(setTimeout(fn, ms)); };
  const clear = () => { timers.forEach(clearTimeout); timers = []; };

  const board = (s, done) => {
    $('#fld-clock').textContent = clock(s);
    const prev = idx > 0 ? steps[idx - 1] : { s0: 0, s1: 0 }, sc = done ? s : prev;
    $('#fld-sh').textContent = sc.s0; $('#fld-sa').textContent = sc.s1;
    body.querySelector('.fld-team.a').classList.toggle('on', s.o === 1); body.querySelector('.fld-team.h').classList.toggle('on', s.o === 0);
    const off = s.o === 1 ? G.away : G.home, def = s.o === 1 ? G.home : G.away;
    $('#fld-down').textContent = s.pos ? `${ordD[s.down] || ''} & ${s.goal ? 'goal' : s.dist} · ball on ${s.yl === 50 ? 'the 50' : s.yl < 50 ? `${off} ${s.yl}` : `${def} ${100 - s.yl}`}` : s.kind === 'final' ? 'Final' : '';
  };
  const place = (abs, y, ms, arc) => {
    bx.style.transitionDuration = `${ms}ms`; bx.style.transform = `translate(${xOf(abs)}px, ${y}px)`;
    by.classList.remove('arc1', 'arc2');
    if (arc && ms) { void by.getBoundingClientRect(); by.style.animationDuration = `${ms}ms`; by.classList.add(`arc${arc}`); }
  };
  const lines = (s, end) => {
    if (s.pos || s.kind === 'break' || s.kind === 'final' || s.kind === 'deftd') { los.style.display = s.pos ? '' : 'none'; fdl.style.display = s.pos && s.fd != null ? '' : 'none'; }
    if (s.pos) { los.setAttribute('x1', xOf(s.from)); los.setAttribute('x2', xOf(s.from)); if (s.fd != null) { fdl.setAttribute('x1', xOf(s.fd)); fdl.setAttribute('x2', xOf(s.fd)); } }
    const d0 = s.drive, d1 = end && !s.back ? clamp(s.to, 0, 100) : s.from;
    if (s.pos && d0 != null) { drv.setAttribute('x', xOf(Math.min(d0, d1))); drv.setAttribute('width', Math.abs(d1 - d0) * YD); drv.setAttribute('class', `fld-drive ${s.o === 1 ? 'a' : 'h'}`); drv.style.display = ''; } else if (!s.pos && s.kind !== 'inj' && s.kind !== 'note') drv.style.display = 'none';
  };
  const finish = (s) => {
    board(s, true); lines(s, true);
    flash.textContent = s.flash; flash.setAttribute('class', `fld-flash ${s.tone} ${s.flash ? 'on' : ''}`);
    const zone = s.flash === 'TOUCHDOWN' || s.flash === 'FIELD GOAL';
    fz.setAttribute('x', s.o === 1 ? W - FX : 0); fz.setAttribute('class', `fld-flashz ${zone ? 'on' : ''}`);
    if (s.kind === 'final') { playing = false; $('#fld-play').textContent = 'Replay'; box(); }
  };
  // show step i; animate = move the ball, otherwise jump straight to how the play ended
  const show = (i, animate) => {
    clear(); idx = clamp(i, 0, steps.length - 1);
    const s = steps[idx], move = Math.round(560 / speed), moves = s.pos && (s.to !== s.from || s.arc);
    $('#fld-text').textContent = s.text; $('#fld-text').className = `fld-text ${s.tone}`;
    $('#fld-n').textContent = `${idx + 1} of ${steps.length}`;
    body.querySelectorAll('#fld-log .cur').forEach((e) => e.classList.remove('cur'));
    const row = $('#fld-log').children[idx]; if (row) { row.classList.add('cur'); const L = $('#fld-log'); L.scrollTop = Math.max(0, row.offsetTop - L.offsetTop - L.clientHeight / 2); }
    flash.setAttribute('class', 'fld-flash'); fz.setAttribute('class', 'fld-flashz');
    if (!animate) { place(s.back ? s.from : s.to, s.back ? s.y0 : s.y1, 0); finish(s); return; }
    board(s, false); lines(s, false);
    place(s.from, s.y0, 0);
    const go = () => { if (idx < steps.length - 1 && playing) show(idx + 1, true); };
    if (!moves) { later(() => { finish(s); later(go, (s.flash || s.tone === 'hd' ? 1100 : 420) / speed); }, 60); return; }
    later(() => { place(s.to, s.y1, move, s.arc); later(() => { finish(s); later(() => { if (s.back) place(s.from, s.y0, 0); go(); }, (s.flash ? 1200 : 360) / speed); }, move); }, 40);
  };
  const box = () => {
    const rows = run.players.filter((p) => p.pid && p.pts > 0.05).sort((a, b) => b.pts - a.pts).slice(0, 12);
    $('#fld-box').innerHTML = `<h3>Fantasy points in this game</h3><table class="data"><thead><tr><th>Player</th><th>Team</th><th>Fantasy team</th><th class="num">Points</th></tr></thead><tbody>${rows.map((p) => {
      const st = starters.get(p.pid), own = st || ctx.ownerOf?.(p.pid);
      return `<tr><td>${posBadge(p.pos)} ${esc(p.name)}</td><td>${esc(p.team)}</td><td>${own ? `${teamChip(own, { size: 18 })}${st ? '' : ' <span class="muted small">bench</span>'}` : '<span class="muted">–</span>'}</td><td class="num"><b>${fmt1(p.pts)}</b></td></tr>`;
    }).join('')}</tbody></table>`;
  };
  const load = (r, label) => {
    run = r; steps = buildSteps(r.frames); playing = true; $('#fld-play').textContent = 'Pause'; $('#fld-box').innerHTML = '';
    const wx = r.wx ? `${Math.round(r.wx.temp)}°F, ${Math.round(r.wx.wind)} mph wind${r.wx.wet ? ', wet' : ''}` : 'indoors';
    $('#fld-sub').textContent = `Week ${res.w} · ${wx} · ${label}`;
    $('#fld-log').innerHTML = steps.map((s) => `<div data-i="${s.i}" class="${s.tone}">${esc(r.log[s.i])}</div>`).join('');
    drv.style.display = 'none';
    show(0, true);
  };
  $('#fld-play').addEventListener('click', () => {
    if (idx >= steps.length - 1) { playing = true; $('#fld-play').textContent = 'Pause'; $('#fld-box').innerHTML = ''; drv.style.display = 'none'; show(0, true); return; }
    playing = !playing; $('#fld-play').textContent = playing ? 'Pause' : 'Play';
    if (playing) show(idx + 1, true); else { clear(); show(idx, false); }
  });
  const pause = () => { playing = false; $('#fld-play').textContent = idx >= steps.length - 1 ? 'Replay' : 'Play'; };
  $('#fld-speed').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; speed = Number(b.dataset.v); body.querySelectorAll('#fld-speed button').forEach((x) => x.classList.toggle('active', x === b)); svg.style.setProperty('--spd', speed); });
  $('#fld-prev').addEventListener('click', () => { show(idx - 1, false); pause(); });
  $('#fld-next').addEventListener('click', () => { show(idx + 1, false); pause(); });
  $('#fld-end').addEventListener('click', () => { show(steps.length - 1, false); pause(); });
  $('#fld-new').addEventListener('click', () => load(rp.one(), 'one simulation, picked at random'));
  $('#fld-log').addEventListener('click', (e) => { const r = e.target.closest('[data-i]'); if (!r) return; show(Number(r.dataset.i), false); pause(); });
  body.querySelectorAll('.fld-pick').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.side, v = Number(b.dataset.v), r = rp.find(k, v), got = r[k];
    load(r, `a game where ${side[k].abbr} scores ${got}${got === v ? `, its ${b.dataset.p}th-percentile score` : ` (closest found to its ${b.dataset.p}th-percentile ${v})`}`);
  }));
  live = { stop: clear };
  if (!dlg.open) dlg.showModal();
  load(rp.one(), 'one simulation, picked at random');
}
