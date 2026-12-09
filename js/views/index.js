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
import model from './model.js';
import weeklysim from './weeklysim.js';

// The site leads with the simulation and what is counted from it. League reference pages
// (players, transactions, draft, league history, how the numbers are made) sit together under Info.
export const NAV = [
  ['weeklysim', 'Weekly Simulation'], ['model', 'Model'], ['analytics', 'Analytics'], ['playoffs', 'Playoffs'],
  ['standings', 'Standings'], ['matchups', 'Matchups'], ['teams', 'Teams'], ['info', 'Info'],
];
export const INFO = [['players', 'Players'], ['transactions', 'Transactions'], ['draft', 'Draft'], ['history', 'History'], ['about', 'How it works']];
export const HOME = 'weeklysim';
// which nav item a view belongs to, and its page title
export const SECTION = { team: 'teams', info: 'info', ...Object.fromEntries(INFO.map(([k]) => [k, 'info'])) };
export const TITLES = { ...Object.fromEntries(NAV), ...Object.fromEntries(INFO), team: 'Teams', info: 'Players' };

const inInfo = (key, view) => async (ctx, ...params) => {
  const out = await view(ctx, ...params);
  const bar = `<div class="m-head"><div class="filters m-tabs"><div class="seg">${INFO.map(([k, l]) => `<a href="#/${k}" class="${k === key ? 'active' : ''}">${l}</a>`).join('')}</div></div></div>`;
  return { html: bar + (typeof out === 'string' ? out : out.html), mount: typeof out === 'string' ? null : out.mount };
};

export const views = {
  standings, matchups, teams: teamsList, team: teamView, playoffs, analytics, model, weeklysim,
  players: inInfo('players', players), transactions: inInfo('transactions', transactions), draft: inInfo('draft', draft), history: inInfo('history', history), about: inInfo('about', about),
  info: inInfo('players', players),
};
