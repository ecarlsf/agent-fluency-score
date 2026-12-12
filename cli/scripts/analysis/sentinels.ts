/**
 * Sentinel flagging (docs/DESIGN.md §6). Run from cli/:
 *   npx tsx scripts/analysis/sentinels.ts --runs <runs/v2> --schedule <file> [--json]
 * Prints every session, its sentinels' costs, and the flagged list.
 */
import { slotKey } from "../../src/analysis/records.js";
import { analyseSentinels } from "../../src/analysis/sentinels.js";
import { judgeRuns, readSchedule } from "../../src/analysis/study.js";
import { parseArgs, die } from "./args.js";

const args = parseArgs(process.argv.slice(2));
const judged = judgeRuns(args.get("runs") ?? die("--runs <runs/v2> is required"));
const schedule = readSchedule(args.get("schedule") ?? die("--schedule <file> is required"));
const scheduled = new Set(schedule.slots.map((s) => slotKey(s.tool, s.task, s.rep)));
const rep = analyseSentinels(
  judged.all.filter((j) => j.attempt.sentinel).map((j) => j.attempt),
  (a) => judged.all.find((j) => j.attempt === a)!.void,
  judged.all.filter((j) => j.attempt.latest && !j.void && scheduled.has(slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep))).map((j) => j.attempt),
);
if (args.has("json")) {
  console.log(JSON.stringify(rep, null, 2));
} else {
  const usd = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `$${x.toFixed(2)}`);
  console.log(`Median sentinel cost ${usd(rep.median)}. Flag below ${usd(rep.low)} or above ${usd(rep.high)}.`);
  for (const s of rep.sessions) console.log(`Session ${s.session}: open ${usd(s.open?.cost)}, close ${usd(s.close?.cost)}, ${s.slots.length} attempts${s.flagged ? `, FLAGGED: ${s.reasons.join("; ")}` : ""}`);
  console.log(`Flagged sessions: ${rep.flagged.length ? rep.flagged.join(", ") : "none"}`);
}
