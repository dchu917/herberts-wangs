import { CONFIG } from '../config.js';

export default async function about(ctx) {
  const S = ctx.S;
  return `<div class="card prose">
  <h2>About this site</h2>
  <p>A custom hub for <b>${CONFIG.leagueName}</b>. Every number is pulled live from Sleeper's public API when you open the page — there is no server and nothing to sync. Hit <b>Refresh</b> in the header for the latest scores.</p>

  <h3>Data</h3>
  <ul>
    <li><b>League data</b> (rosters, matchups, transactions, brackets, draft picks): Sleeper API.</li>
    <li><b>Projections</b>: RotoWire weekly projections delivered through Sleeper, re-scored with this league's scoring rules.</li>
    <li><b>Player stats</b>: Sleeper season and weekly stats, re-scored with league rules. The full player database is cached in your browser for 24 hours.</li>
    <li><b>Game status</b>: Sleeper's NFL schedule (pre-game / in-game / final) decides which players are locked.</li>
    <li><b>Betting lines and player props</b>: game over/unders, spreads and player prop lines (DraftKings numbers) from ESPN's public feeds. Only the season, week and ESPN's own game and team ids are sent. They are used to check the simulation, never to tune it. The saved Model snapshot fills in game lines ESPN lacks.</li>
    <li><b>Injury reports</b>: dated injury tags from ESPN's team rosters, with Sleeper's tags as a fallback.</li>
    <li><b>Weather</b>: Open-Meteo's free forecast for each outdoor stadium. Only the stadium's coordinates and the game date are sent. Without a forecast, the stadium's seasonal normal is used.</li>
    <li><b>Playoffs and Analytics</b>: the Title odds and Playoff paths tabs (under Playoffs) and the Roster dependency, Weekly projections and Lineup lab tabs (under Analytics) are counted from simulated worlds (see below). Injury history is a saved snapshot of the Antigravity analytics model; it is not live, and <code>tools/sync_model.sh</code> refreshes it.</li>
  </ul>

  <h3>Analytics</h3>
  <ul>
    <li><b>All-play record</b>: your record if you played every other team every week.</li>
    <li><b>Luck</b>: actual head-to-head wins minus all-play expected wins (all-play win rate × games). Positive = you won more than your scores deserved.</li>
    <li><b>Max PF / lineup efficiency</b>: the best lineup you could have started each week from your roster's actual points, using this league's slots (${S.starterSlots.join(', ')}).</li>
    <li><b>Power score</b>: 50 + 10 × (0.4·z(all-play %) + 0.3·z(points per game) + 0.3·z(last-3-week average)). 50 is league average.</li>
  </ul>

  <h3>Win probabilities &amp; playoff odds</h3>
  <ul>
    <li><b>This week and future weeks</b>: every NFL game of the week is simulated snap by snap (the <a href="#/weeklysim">Weekly Simulation</a> tab), and each fantasy team's score is added up from those games. Points already scored are locked in. Projected totals and win probabilities on Standings and Matchups are the averages of those simulations. Lineups are the ones set on Sleeper this week, and the best projected lineup for later weeks.</li>
    <li><b>Tuned to one thing</b>: Sleeper's player projections set every average. Betting lines, prop lines and real results are held back as checks.</li>
    <li><b>Injuries</b>: players on the injury report can be ruled out in a simulated week (Questionable 25%, Doubtful 90%), anyone can be a late scratch or leave a game early, and for later weeks new injuries build up at the rate real regulars have missed games since 2023. When a starter is ruled out the manager is assumed to start the best bench player who fits.</li>
    <li><b>Game management</b>: each offense decides play by play. On fourth down it punts, kicks or goes for it depending on distance, field position, score and time. A team leading late kneels to run out the clock; a team out of field-goal range kneels to end the half. In the two-minute drill the offense calls its timeouts, spikes the ball when it has none left and the clock is running, and kicks a field goal on any down when a half is about to expire.</li>
    <li><b>Team and player tendencies</b>: how much a team throws and runs, its pace, and its sack and interception rates come from the week's projections. Who gets the ball comes from history: each player's share of his team's targets, carries and red-zone work in the games he has played for that team, recent games counting most. A player with little history on the team (a rookie, a trade) leans on his projected share until he has some, and a player without a projection this week gets nothing. Catch rate and yards per catch or carry stay as projected. How often a team goes for it on fourth down comes from ESPN's team totals; every team-season has its own number (that season's record plus last season's at half weight), pulled toward that season's league average because one season is a small sample.</li>
    <li><b>Watch a game</b>: click any NFL game in Weekly Simulation to play one simulation of it on a field, with each team's 10th and 90th percentile scores and a button to watch a game that ends at either one. Click any fantasy matchup (Weekly Simulation, the bracket, a world, the Matchups page) for both lineups, each starter's simulated range, who decides it and the NFL games both sides share.</li>
    <li><b>Replaying a finished season's playoffs</b>: pick a past season and open Playoffs. The bracket is replayed from the moment the playoffs began: real seeds, each team's roster and best projected lineup that week, and pre-game projections, with no knowledge of what happened next. "No injuries" replays it with nobody getting hurt. A second table replays the bracket from the start of every round, knowing the real results and real injuries up to then, next to the same replay with everyone who was fit when the playoffs began put back, which shows what the injuries in between cost each team.</li>
    <li><b>How wide the ranges are</b>: mostly a product of each player's role in the play-by-play. A small nudge comes from traits that repeat year to year (touchdown share, yards per touch, uneven workload, catch rate); a player's own boom-or-bust record barely repeats and gets almost no weight. One overall scale is set from the season backtest.</li>
    <li><b>Season backtest</b>: <code>node tools/evals.mjs</code> replays every finished week with only pre-kickoff information and scores the simulation against real player scores, closing prop lines and game lines. The broad check on the engine is who won: the Brier score of each game's simulated home-win chance against the real result (0 is perfect, 0.250 is a coin flip), next to the betting line's score on the same games. It also checks the width of the ranges (too narrow would mean the simulation is overconfident). A scheduled GitHub job asks Sleeper every four hours whether another week has gone final and reruns the backtest when one has. The Weekly Simulation tab shows the latest run.</li>
    <li><b>Season simulation</b>: one season for every simulation of the remaining weeks (5,000 unless you change it in Weekly Simulation). Season 1 is simulation 1 of every week, so teams that share or face the same NFL players move together and each week follows from the one before. Covers the remaining schedule${S.medianGame ? ', including the weekly median game' : ''}. Seeds go by wins, then points for. The ${S.nPlayoff}-team bracket follows Sleeper's fixed format${S.nPlayoff === 6 ? ' (seeds 1–2 get byes; 1 meets the 4/5 winner, 2 meets the 3/6 winner)' : ''}. Once the real bracket exists the model uses it and any results already in.</li>
    <li><b>Worlds</b>: each simulated season is a "world": one play-by-play version of every remaining week's NFL games, the fantasy scores that follow from them, the final standings and the bracket. Every world is recorded, and the Playoffs and Analytics tabs count over them: how often two teams meet and who wins, what a seed is worth, how a team's title odds move when one of its players booms or busts, and what a different lineup does when the same worlds are replayed with it. The Title odds tab can also rebuild the worlds with no injuries or with injury rates at 1.5×.</li>
    <li><b>Weeks in order</b>: inside a world the weeks are played in sequence. Simulation 1 of Week 15 starts from what happened in simulation 1 of Week 14: a player who sat out sits again 54–73% of the time depending on position (85% if he is on injured reserve), one who left a game early sits the next week 21–54% of the time and leaves early again 18–36% of the time if he plays, and everyone else sits about 3–5% of the time. Those rates are measured on NFL regulars over 2023–2026. His backup inherits the work in the weeks he misses, and his fantasy team plays its bench. Scoring form is not carried over, because it barely exists in the same data: a 10-point surprise was worth about 0.4 points the following week. On the fantasy side, seeds come from that world's remaining regular-season results and each playoff round is played by the winners of the round before.</li>
    <li><b>What's at stake</b>: the same simulations grouped by the team's result in the next week${S.medianGame ? ' (head-to-head and median)' : ''}, which shows clinching and elimination scenarios.</li>
    <li><b>Draft order</b>: non-playoff teams pick first in reverse seed order; playoff teams are ordered by the round they were eliminated (worse seed first within a round); the runner-up picks second-to-last and the champion last.</li>
  </ul>

  <h3>Hosting</h3>
  <p>The site is plain HTML, CSS and JavaScript modules — no build step. Any static host works (GitHub Pages, Vercel, Netlify). The league is configured in <code>js/config.js</code>; when the league renews on Sleeper, the site finds the new season automatically through a league member's league list.</p>
  <p class="muted small">Inspired by <a href="https://skora7.github.io/herberts-wangs-dashboard/" target="_blank" rel="noopener">the league's original dashboard</a>.</p>
  </div>`;
}
