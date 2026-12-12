/**
 * Run order and session rule (docs/DESIGN.md §6). Run from cli/:
 *
 *   npx tsx scripts/analysis/schedule.ts generate --seed <n> --out <dir>
 *       writes <dir>/schedule.json and <dir>/schedule.md
 *   npx tsx scripts/analysis/schedule.ts check --schedule <file>
 *   npx tsx scripts/analysis/schedule.ts next --schedule <file> --runs <runs/v2> [--end-session]
 *       prints the one next attempt to run: a sentinel, a re-run of a void, or the next slot
 */
import fs from "fs";
import path from "path";
import { checkSchedule, makeSchedule, nextAction, scheduleMarkdown } from "../../src/analysis/schedule.js";
import { judgeRuns, readSchedule, slotStates } from "../../src/analysis/study.js";
import { parseArgs, die } from "./args.js";

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

if (cmd === "generate") {
  const seed = Number(args.get("seed"));
  const out = args.get("out") ?? die("--out <dir> is required");
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) die("--seed must be an integer from 0 to 4294967295");
  const s = makeSchedule(seed);
  fs.mkdirSync(out, { recursive: true });
  for (const f of ["schedule.json", "schedule.md"]) {
    if (fs.existsSync(path.join(out, f)) && !args.has("force")) die(`${path.join(out, f)} exists. The committed schedule is never overwritten; pass --force only for a scratch folder.`);
  }
  fs.writeFileSync(path.join(out, "schedule.json"), JSON.stringify(s, null, 2) + "\n");
  fs.writeFileSync(path.join(out, "schedule.md"), scheduleMarkdown(s));
  console.log(`Wrote ${path.join(out, "schedule.json")} and schedule.md (seed ${seed}, ${s.slots.length} slots).`);
} else if (cmd === "check") {
  const s = readSchedule(args.get("schedule") ?? die("--schedule <file> is required"));
  const problems = checkSchedule(s);
  const again = JSON.stringify(makeSchedule(s.seed).slots) === JSON.stringify(s.slots);
  if (!again) problems.push(`the slots do not match what seed ${s.seed} generates`);
  if (problems.length) die(`Schedule problems:\n  ${problems.join("\n  ")}`);
  console.log(`Schedule is sound and matches seed ${s.seed}.`);
} else if (cmd === "next") {
  const s = readSchedule(args.get("schedule") ?? die("--schedule <file> is required"));
  const runs = args.get("runs") ?? die("--runs <runs/v2> is required");
  const { slots, sentinels } = slotStates(s, judgeRuns(runs));
  const a = nextAction(s, slots, sentinels, args.has("end-session"));
  console.log(a.message);
  if (args.has("json")) console.log(JSON.stringify(a));
} else {
  die("usage: schedule.ts generate --seed <n> --out <dir> | check --schedule <file> | next --schedule <file> --runs <dir> [--end-session]");
}
