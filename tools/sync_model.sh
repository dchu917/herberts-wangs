#!/bin/sh
# Copies the Antigravity model outputs into the site as a static snapshot.
# Usage: tools/sync_model.sh [path-to-herberts-wangs-analytics]
SRC="${1:-$HOME/.gemini/antigravity/scratch/herberts-wangs-analytics}/outputs"
DST="$(cd "$(dirname "$0")/.." && pwd)/data/model"
mkdir -p "$DST"
for f in monte_carlo_results inj_2026_focus mor_packed playoff_hypotheticals ideal_playoff_paths \
         team_concentration player_leverage_atlas ktc_stack_arbitrage weekly_projections_payload game_by_game_hedge; do
  cp "$SRC/$f.json" "$DST/$f.json" && echo "copied $f.json"
done
# Correlation targets the Weekly Simulation is checked against.
python3 - "$SRC/variance_covariance_model.json" "$DST/corr_targets.json" <<'PY'
import json, sys
v = json.load(open(sys.argv[1]))
json.dump({'slots': v['slots'], 'same_team': v['same_team_net'], 'opp_team': v['opp_team_net'],
           'cv': {k: a['cv'] for k, a in v['arch_stats'].items()}, 'n_games': v['n_nfl_games_calibrated']}, open(sys.argv[2], 'w'))
print('wrote corr_targets.json')
PY
date -u +"%Y-%m-%dT%H:%M:%SZ" > "$DST/synced_at.txt"
