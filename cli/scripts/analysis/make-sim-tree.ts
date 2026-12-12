/**
 * Builds a simulated runs/v2 tree for an end-to-end check of the scripts. Simulated data only. Run from cli/:
 *   npx tsx scripts/analysis/make-sim-tree.ts --runs <empty folder> --schedule <schedule.json>
 *       [--seed 1] [--ratio 1.9] [--sigma 0.3] [--non-pass 0.1] [--void-rate 0.08] [--session-size 25] [--max-steps n]
 * It follows the session rule (the same nextAction as schedule.ts next) step by step, writing one fake attempt per
 * step in the run-log format. Sentinel 4 is given three times the cost, so session 2 is flagged.
 */
import fs from "fs";
import { buildSimTree } from "../../src/analysis/sim-tree.js";
import { readSchedule } from "../../src/analysis/study.js";
import { parseArgs, die } from "./args.js";

const args = parseArgs(process.argv.slice(2));
const runs = args.get("runs") ?? die("--runs <folder> is required");
if (fs.existsSync(runs) && fs.readdirSync(runs).some((f) => f !== "schedule.json" && f !== "schedule.md")) die(`${runs} is not empty`);
const schedule = readSchedule(args.get("schedule") ?? die("--schedule <file> is required"));
const num = (k: string, d: number) => Number(args.get(k) ?? d);
const { steps } = buildSimTree(runs, {
  seed: num("seed", 1), scheduleSeed: schedule.seed, trueRatio: num("ratio", 1.9), sigma: num("sigma", 0.3),
  nonPass: num("non-pass", 0.1), voidRate: num("void-rate", 0.08), sessionSize: num("session-size", 25),
  sentinelCostFactor: { 4: 3 }, maxSteps: args.has("max-steps") ? num("max-steps", 0) : undefined,
});
const count = (k: string) => steps.filter((s) => s === k).length;
console.log(`${steps.length} steps: ${count("run")} slots, ${count("rerun_void")} void re-runs, ${count("open_session")} sessions opened, ${count("close_session")} closed, ${count("rerun_sentinel")} sentinel re-runs. Last: ${steps.at(-1)}.`);
