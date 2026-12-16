// League this site is built for. The site follows Sleeper's season links
// (previous_league_id) backwards for history, and looks up the commissioner
// user's leagues to find next season's renewal automatically.
export const CONFIG = {
  leagueName: "Herbert's Wangs",
  rootLeagueId: '1312004884693807104', // 2026 season
  trackUserId: '1003810804153544704',  // dchu17 — used to discover renewed seasons
  trackUsername: 'dchu17',
  simTrials: 20000,
  // League rule, not a Sleeper setting: in the 6-team bracket the 3 seed chooses the 5 or 6 seed as
  // its quarterfinal opponent (the 4 seed plays the other), and the 1 seed chooses either
  // quarterfinal winner as its semifinal opponent (the 2 seed plays the other). js/sim.js
  opponentPicks: true,
  // Players to treat as out from a given week to the end of that season while Sleeper still lists them
  // as available. They are taken off their fantasy roster for those weeks (js/data.js), so the weekly
  // and season simulations play the best bench option instead, and the Playoffs page lists them.
  ruledOut: [
    { season: '2026', pid: '11584', name: 'Bucky Irving', from: 15, why: 'the Bucs say they expect to play without him, and he was seen in a walking boot on Dec 16' },
  ],
};

export const POSITIONS = ['QB', 'RB', 'WR', 'TE'];
export const SLOT_ELIGIBILITY = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'],
  WRRB_FLEX: ['RB', 'WR'],
  REC_FLEX: ['WR', 'TE'],
  SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
};
