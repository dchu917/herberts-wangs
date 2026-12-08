# Herbert's Wangs — League Hub

A custom website for the **Herbert's Wangs** dynasty league on Sleeper (league `1312004884693807104`).
Everything is fetched live from Sleeper's public API in the browser — no server, no build step, no data sync.

## Pages
- **Standings** — official record (incl. median games), H2H vs median split, PF/PA, Max PF, lineup efficiency, all-play, luck, streak, playoff & title odds; this week's matchups with win probabilities.
- **Matchups** — Sleeper-style head-to-head cards for any week: starters by slot, bench, league nicknames, live points + RotoWire projections, win probability, median result.
- **Teams** — roster (starters/bench/IR/taxi) with season stats, weekly scoring chart, schedule, owned future picks, recent moves.
- **Players** — every QB/RB/WR/TE re-scored with league rules; filter by position, rostered/free agent, search. Click any player for a game log.
- **Transactions** — trades, waivers (FAAB bids), free agents; FAAB spent, trades per team, best pickups (started points since add).
- **Draft** — projected next draft order with current pick owners, Monte Carlo draft-slot odds, future pick ledger, past draft boards.
- **Playoffs** — 20,000-run season + bracket simulation: playoff/bye/final/title odds, seed distribution, “what's at stake” clinching table, bracket.
- **Analytics** — power rankings with movement, luck chart, weekly score heatmap, lineup efficiency, positional strength, scoring profile, season records.
- **History** — every season in the Sleeper chain (2024→): champions, all-time standings, record book, all-time H2H matrix.

## Run locally
```
python3 -m http.server 8780
```
then open http://localhost:8780. (ES modules need to be served over HTTP, not opened as a file.)

## Deploy
Upload the folder to any static host — GitHub Pages, Vercel, Netlify. No environment variables.

## Configure
`js/config.js` holds the league id and the user whose league list is used to discover renewed seasons.
Model details are on the site's **About** page.
