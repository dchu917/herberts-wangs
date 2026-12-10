#!/usr/bin/env node
// Run by .github/workflows/sleeper-poll.yml every four hours. The site itself reads Sleeper live in the
// browser, so what this keeps fresh is what is precomputed: the season backtest
// (data/evals/backtest_<season>.json) and penalty luck (data/penalties/<season>.json), which need
// redoing each time another NFL week goes final. It asks Sleeper where the season stands and reruns
// each only when there is something new.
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
const force = process.argv.includes('--force');
const read = (...parts) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', ...parts), 'utf8')); } catch { return null; } };
const have = read('evals', `backtest_${season}.json`), pen = read('penalties', `${season}.json`);
console.log(`Sleeper: ${season} season, NFL week ${state.week}; weeks 1-${final} are final. Backtest on file covers weeks ${have ? `${have.from}-${have.to}` : 'none'}; penalty luck is through Week ${pen ? pen.through : 'none'}.`);
if (!final) { console.log('No finished weeks yet. Nothing to do.'); process.exit(0); }
const run = (tool) => spawnSync(process.execPath, [path.join(ROOT, 'tools', tool), '--season', season], { stdio: 'inherit' }).status ?? 1;
let status = 0;
if (!have || have.to < final || force) { console.log(`Rerunning the backtest through Week ${final}…`); status ||= run('evals.mjs'); } else console.log('Backtest is up to date.');
// penalty luck decides for itself which weeks ESPN has finished, so a week it cannot see yet is retried on the next poll
if (!pen || pen.through < final || force) { console.log(`Rebuilding penalty luck through Week ${final}…`); status ||= run('penalties.mjs'); } else console.log('Penalty luck is up to date.');
process.exit(status);
