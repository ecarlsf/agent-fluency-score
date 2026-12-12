/**
 * Void classification over a runs folder (docs/DESIGN.md §6). Run from cli/:
 *   npx tsx scripts/analysis/voids.ts --runs <runs/v2> [--json]
 * Prints every void attempt with its reasons, then the per-tool void table.
 */
import { TOOLS, TOOL_NAMES } from "../../src/analysis/constants.js";
import { judgeRuns } from "../../src/analysis/study.js";
import { parseArgs, die } from "./args.js";

const args = parseArgs(process.argv.slice(2));
const judged = judgeRuns(args.get("runs") ?? die("--runs <runs/v2> is required"), args.get("pinned-model"));
const voids = judged.all.filter((j) => j.void).map((j) => ({
  attemptId: j.attempt.record.attemptId, tool: j.attempt.tool, task: j.attempt.task, rep: j.attempt.rep,
  sentinel: j.attempt.sentinel, latest: j.attempt.latest, reasons: j.reasons,
}));
const table = TOOLS.map((tool) => {
  const recs = judged.all.filter((j) => j.attempt.tool === tool && !j.attempt.sentinel);
  return { tool, attempts: recs.length, voids: recs.filter((j) => j.void).length };
});
if (args.has("json")) {
  console.log(JSON.stringify({ voids, table }, null, 2));
} else {
  for (const v of voids) console.log(`${v.attemptId}${v.sentinel ? " (sentinel)" : ""}${v.latest ? "" : " (previous)"}\n  ${v.reasons.map((r) => `${r.rule}: ${r.detail}`).join("\n  ")}`);
  console.log(`\nTool          Attempts  Voids (sentinels excluded)`);
  for (const r of table) console.log(`${TOOL_NAMES[r.tool].padEnd(14)}${String(r.attempts).padStart(8)}${String(r.voids).padStart(7)}`);
}
