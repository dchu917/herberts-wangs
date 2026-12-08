// League this site is built for. The site follows Sleeper's season links
// (previous_league_id) backwards for history, and looks up the commissioner
// user's leagues to find next season's renewal automatically.
export const CONFIG = {
  leagueName: "Herbert's Wangs",
  rootLeagueId: '1312004884693807104', // 2026 season
  trackUserId: '1003810804153544704',  // dchu17 — used to discover renewed seasons
  trackUsername: 'dchu17',
  simTrials: 20000,
};

export const POSITIONS = ['QB', 'RB', 'WR', 'TE'];
export const SLOT_ELIGIBILITY = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'],
  WRRB_FLEX: ['RB', 'WR'],
  REC_FLEX: ['WR', 'TE'],
  SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
};
