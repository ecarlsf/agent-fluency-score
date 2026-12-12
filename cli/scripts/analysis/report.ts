/**
 * The analysis report (docs/DESIGN.md §8, §9). Run from cli/:
 *   npx tsx scripts/analysis/report.ts --runs <runs/v2> --schedule <runs/v2/schedule.json> --out <folder>
 *       [--defective-task <n>]...   tasks named defective after the freeze (sensitivity analysis 3)
 *       [--incomplete]              report on incomplete data; every output is stamped NOT A RESULT
 *
 * Refuses to run unless all 100 scheduled attempts have a finished, non-void record.
 */
import { writeReport } from "../../src/analysis/report.js";
import { IncompleteDataError, readSchedule, runStudy } from "../../src/analysis/study.js";
import { parseArgs, die } from "./args.js";

const args = parseArgs(process.argv.slice(2));
const runsRoot = args.get("runs") ?? die("--runs <runs/v2> is required");
const schedule = readSchedule(args.get("schedule") ?? die("--schedule <file> is required"));
const out = args.get("out") ?? die("--out <folder> is required");
const defectiveTasks = args.all("defective-task").map(Number);
if (defectiveTasks.some((t) => !Number.isInteger(t) || t < 1 || t > 5)) die("--defective-task takes a task number from 1 to 5");

try {
  const result = runStudy({ runsRoot, schedule, incomplete: args.has("incomplete"), defectiveTasks });
  const files = writeReport(result, out);
  if (result.notAResult) console.log("NOT A RESULT: the data are incomplete.");
  console.log(`Verdict: ${result.main.decision.verdict}${result.notAResult ? " (NOT A RESULT)" : ""}`);
  console.log(`Wrote ${files.join(", ")}`);
} catch (e) {
  if (e instanceof IncompleteDataError) die(e.message);
  throw e;
}
