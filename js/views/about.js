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
    <li><b>This week</b>: each team's mean = points already locked + remaining projection for starters whose games haven't finished (half the projection if a game is in progress), nudged 35% toward the team's season average. The spread is the team's weekly standard deviation (shrunk toward the league's with 6 weeks of prior weight) scaled by √(share of projection still to play).</li>
    <li><b>Future weeks</b>: mean = 60% best projected lineup + 40% season average, with the same team spread.</li>
    <li><b>Season simulation</b>: ${CONFIG.simTrials.toLocaleString()} runs of the remaining schedule${S.medianGame ? ', including the weekly median game' : ''}. Seeds go by wins, then points for. The ${S.nPlayoff}-team bracket follows Sleeper's fixed format${S.nPlayoff === 6 ? ' (seeds 1–2 get byes; 1 meets the 4/5 winner, 2 meets the 3/6 winner)' : ''}. Once the real bracket exists the model uses it and any results already in.</li>
    <li><b>What's at stake</b>: the same simulations grouped by the team's result in the next week${S.medianGame ? ' (head-to-head and median)' : ''}, which shows clinching and elimination scenarios.</li>
    <li><b>Draft order</b>: non-playoff teams pick first in reverse seed order; playoff teams are ordered by the round they were eliminated (worse seed first within a round); the runner-up picks second-to-last and the champion last.</li>
  </ul>

  <h3>Hosting</h3>
  <p>The site is plain HTML, CSS and JavaScript modules — no build step. Any static host works (GitHub Pages, Vercel, Netlify). The league is configured in <code>js/config.js</code>; when the league renews on Sleeper, the site finds the new season automatically through ${CONFIG.trackUsername}'s league list.</p>
  <p class="muted small">Inspired by <a href="https://skora7.github.io/herberts-wangs-dashboard/" target="_blank" rel="noopener">the league's original dashboard</a>.</p>
  </div>`;
}
