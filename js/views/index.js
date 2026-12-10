import standings from './standings.js';
import matchups from './matchups.js';
import { teamsList, teamView } from './teams.js';
import players from './players.js';
import transactions from './transactions.js';
import draft from './draft.js';
import playoffs from './playoffs.js';
import analytics from './analytics.js';
import history from './history.js';
import about from './about.js';
import { modelTab, MODEL_ROUTES } from './model.js';
import weeklysim from './weeklysim.js';
import penalties from './penalties.js';

// The site is three sections: the weekly simulation, the playoff picture and analytics. The
// tabs counted from simulated worlds (js/views/model.js) live inside Playoffs and Analytics.
// League reference pages are not in the nav; the footer links to them and they share one tab bar.
export const NAV = [['weeklysim', 'Weekly Simulation'], ['playoffs', 'Playoffs'], ['analytics', 'Analytics']];
export const HOME = 'weeklysim';
const PLAYOFF_TABS = [['', 'Bracket'], ['odds', 'Title odds'], ['paths', 'Playoff paths']];
const ANALYTICS_TABS = [['', 'League'], ['dependency', 'Roster dependency'], ['projections', 'Weekly projections'], ['lineup', 'Lineup lab'], ['injuries', 'Injury history'], ['penalties', 'Penalty luck']];
// Analytics tabs with a view of their own (the rest are counted from the worlds)
const ANALYTICS_OWN = { penalties };
export const INFO = [['standings', 'Standings'], ['matchups', 'Matchups'], ['teams', 'Teams'], ['players', 'Players'], ['transactions', 'Transactions'], ['draft', 'Draft'], ['history', 'History'], ['about', 'How it works']];
// views whose first parameter is a tab: changing anything after it re-renders in place
export const TABBED = new Set(['playoffs', 'analytics']);
export const TITLES = { ...Object.fromEntries(INFO), ...Object.fromEntries(NAV), team: 'Teams', info: 'Standings' };

const bar = (items, active, href) => `<div class="filters m-tabs"><div class="seg">${items.map(([k, l]) => `<a href="${href(k)}" class="${k === active ? 'active' : ''}">${l}</a>`).join('')}</div></div>`;
const parts = (out) => (typeof out === 'string' ? { html: out, mount: null } : out);

// A nav page with tabs: the first tab is the page's own view, the rest are counted from the worlds
// unless they are listed in extra.
const tabbed = (route, tabs, own, extra = {}) => async (ctx, tab = '', a, b) => {
  const key = tabs.some(([k]) => k === tab) ? tab : '';
  const out = key ? (extra[key] ? parts(await extra[key](ctx, a, b)) : await modelTab(ctx, key, a, b)) : parts(await own(ctx));
  return { html: `<div class="m-head">${bar(tabs, key, (k) => `#/${route}${k ? `/${k}` : ''}`)}${out.note || ''}</div>${out.html}`, mount: out.mount };
};
const inInfo = (key, view) => async (ctx, ...params) => {
  const out = parts(await view(ctx, ...params));
  return { html: `<div class="m-head">${bar(INFO, key, (k) => `#/${k}`)}</div>${out.html}`, mount: out.mount };
};
// old #/model/<tab> links
const model = async (ctx, tab = 'odds', ...rest) => {
  location.replace(`#/${MODEL_ROUTES[tab] || 'playoffs/odds'}${rest.length ? `/${rest.map(encodeURIComponent).join('/')}` : ''}`);
  return '<div class="loading"><span class="spinner"></span>Loading…</div>';
};

export const views = {
  weeklysim, model,
  playoffs: tabbed('playoffs', PLAYOFF_TABS, playoffs), analytics: tabbed('analytics', ANALYTICS_TABS, analytics, ANALYTICS_OWN),
  standings: inInfo('standings', standings), matchups: inInfo('matchups', matchups), teams: inInfo('teams', teamsList), team: inInfo('teams', teamView),
  players: inInfo('players', players), transactions: inInfo('transactions', transactions), draft: inInfo('draft', draft),
  history: inInfo('history', history), about: inInfo('about', about), info: inInfo('standings', standings),
};
