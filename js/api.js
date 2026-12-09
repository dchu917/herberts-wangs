// Thin client for Sleeper's public API. Everything is fetched live from the
// browser (Sleeper sends Access-Control-Allow-Origin: *), so there is no backend.
const BASE = 'https://api.sleeper.app';
const mem = new Map();

export function get(path) {
  if (mem.has(path)) return mem.get(path);
  const p = fetch(BASE + path, { cache: 'no-cache' }).then(async (r) => {
    if (!r.ok) throw new Error(`Sleeper ${r.status} on ${path}`);
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  });
  mem.set(path, p);
  p.catch(() => mem.delete(path));
  return p;
}

export function clearCache() { mem.clear(); }

// --- IndexedDB key/value cache (players DB is ~15 MB raw, too big for localStorage) ---
const DB = 'herberts-wangs', STORE = 'kv';
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function idbGet(key) {
  try {
    const db = await openDb();
    return await new Promise((res) => {
      const q = db.transaction(STORE).objectStore(STORE).get(key);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(undefined);
    });
  } catch { return undefined; }
}
export async function idbSet(key, value) {
  try {
    const db = await openDb();
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
  } catch { /* cache is best-effort */ }
}

const FANTASY = new Set(['QB', 'RB', 'WR', 'TE', 'K', 'DEF']);
let playersPromise = null;

// Sleeper asks that /players/nfl be pulled at most once a day — cache it for 24h.
export function getPlayers(force = false) {
  if (playersPromise && !force) return playersPromise;
  playersPromise = (async () => {
    const cached = force ? null : await idbGet('players');
    if (cached && Date.now() - cached.t < 864e5) return cached.v;
    const raw = await get('/v1/players/nfl');
    const v = {};
    for (const [id, p] of Object.entries(raw || {})) {
      if (!p) continue;
      const fp = p.fantasy_positions || (p.position ? [p.position] : []);
      if (!fp.some((x) => FANTASY.has(x))) continue;
      v[id] = {
        id,
        name: p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim(),
        first: p.first_name || '', last: p.last_name || '',
        pos: p.position, fpos: fp, team: p.team || null,
        inj: p.injury_status || null, age: p.age ?? null, exp: p.years_exp ?? null,
        num: p.number ?? null, college: p.college || null,
      };
    }
    idbSet('players', { t: Date.now(), v });
    return v;
  })();
  playersPromise.catch(() => { playersPromise = null; });
  return playersPromise;
}

const POS_Q = 'position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF';
export const api = {
  state: () => get('/v1/state/nfl'),
  user: (u) => get(`/v1/user/${u}`),
  userLeagues: (uid, season) => get(`/v1/user/${uid}/leagues/nfl/${season}`),
  league: (id) => get(`/v1/league/${id}`),
  users: (id) => get(`/v1/league/${id}/users`),
  rosters: (id) => get(`/v1/league/${id}/rosters`),
  matchups: (id, w) => get(`/v1/league/${id}/matchups/${w}`),
  transactions: (id, w) => get(`/v1/league/${id}/transactions/${w}`),
  tradedPicks: (id) => get(`/v1/league/${id}/traded_picks`),
  drafts: (id) => get(`/v1/league/${id}/drafts`),
  draftPicks: (did) => get(`/v1/draft/${did}/picks`),
  draftTradedPicks: (did) => get(`/v1/draft/${did}/traded_picks`),
  winners: (id) => get(`/v1/league/${id}/winners_bracket`),
  losers: (id) => get(`/v1/league/${id}/losers_bracket`),
  schedule: (season) => get(`/schedule/nfl/regular/${season}`),
  projections: (season, w) => get(`/projections/nfl/${season}/${w}?season_type=regular&${POS_Q}`),
  weekStats: (season, w) => get(`/stats/nfl/${season}/${w}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE`),
  // not kept in memory: used to read several seasons of game logs once, then discarded
  weekStatsOnce: (season, w) => fetch(`${BASE}/stats/nfl/${season}/${w}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE`).then((r) => (r.ok ? r.json() : null)),
  seasonStats: (season) => get(`/stats/nfl/${season}?season_type=regular&${POS_Q}`),
  seasonProjections: (season) => get(`/projections/nfl/${season}?season_type=regular&${POS_Q}`),
  playerWeeks: (pid, season) => get(`/stats/nfl/player/${pid}?season_type=regular&season=${season}&grouping=week`),
};
