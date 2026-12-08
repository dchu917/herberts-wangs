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

export const NAV = [
  ['standings', 'Standings'], ['matchups', 'Matchups'], ['teams', 'Teams'], ['players', 'Players'],
  ['transactions', 'Transactions'], ['draft', 'Draft'], ['playoffs', 'Playoffs'], ['analytics', 'Analytics'],
  ['history', 'History'], ['about', 'About'],
];

export const views = { standings, matchups, teams: teamsList, team: teamView, players, transactions, draft, playoffs, analytics, history, about };
