#!/usr/bin/env node
// Run by .github/workflows/sleeper-poll.yml every four hours. The site itself reads Sleeper live in the
// browser, so what this keeps fresh is the one thing that is precomputed: the season backtest
// (data/evals/backtest_<season>.json), which needs redoing each time another NFL week goes final.
// It asks Sleeper where the season stands and reruns the backtest only when there is something new.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const get = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); };
const state = await get('https://api.sleeper.app/v1/state/nfl');
const season = String(state.league_season || state.season);
const schedule = await get(`https://api.sleeper.app/schedule/nfl/regular/${season}`);
const weeks = [...new Set(schedule.map((g) => g.week))];
const final = Math.max(0, ...weeks.filter((w) => schedule.filter((g) => g.week === w).every((g) => g.status === 'complete')));
const file = path.join(ROOT, 'data', 'evals', `backtest_${season}.json`);
let have = null; try { have = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
console.log(`Sleeper: ${season} season, NFL week ${state.week}; weeks 1-${final} are final. Backtest on file covers weeks ${have ? `${have.from}-${have.to}` : 'none'}.`);
if (!final) { console.log('No finished weeks yet. Nothing to do.'); process.exit(0); }
if (have && have.to >= final && !process.argv.includes('--force')) { console.log('Backtest is up to date. Nothing to do.'); process.exit(0); }
console.log(`Rerunning the backtest through Week ${final}…`);
const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'evals.mjs'), '--season', season], { stdio: 'inherit' });
process.exit(r.status ?? 1);
