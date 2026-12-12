/**
 * Writes the report folder: report.json (every number), report.md (the same, for people) and attempts.svg.
 * In report.json, Infinity is written as the string "Infinity" and NaN as "NaN" (JSON has neither).
 */
import fs from "fs";
import path from "path";
import { ALPHA, LARGE_GAP_RATIO, TOOL_NAMES, type Tool } from "./constants.js";
import type { AnalysisResult } from "./analysis.js";
import { attemptsSvg } from "./plot.js";
import { VOID_RULES } from "./voids.js";
import type { StudyResult } from "./study.js";

export const NOT_A_RESULT = "NOT A RESULT";

export function toJson(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v), 2) + "\n";
}

const name = (t: Tool) => TOOL_NAMES[t];

export function fmtNum(x: number | null | undefined, digits = 3): string {
  if (x === null || x === undefined) return "—";
  if (Number.isNaN(x)) return "—";
  if (x === Infinity) return "∞";
  return x.toFixed(digits);
}
const fmtP = (p: number) => (Number.isNaN(p) ? "—" : p < 0.0001 ? p.toExponential(2) : p.toFixed(4));
const usd = (x: number | null | undefined) => (x === null || x === undefined || Number.isNaN(x) ? "—" : x === Infinity ? "never" : `$${x.toFixed(2)}`);

function testsTable(r: AnalysisResult): string[] {
  return [
    `| TypeORM vs | Rank-sum statistic | p (one-sided) | Method | Relabellings | Significant at ${ALPHA} |`,
    `|---|---:|---:|---|---:|---|`,
    ...r.tests.map((t) => `| ${name(t.comparator)} | ${t.statistic} | ${fmtP(t.p)} | ${t.method} | ${t.permutations.toExponential(3)} | ${t.significant ? "yes" : "no"} |`),
  ];
}

function ratioTable(r: AnalysisResult): string[] {
  return [
    `| Task | TypeORM median cost to pass | Pooled comparators' median | Ratio | Note |`,
    `|---:|---:|---:|---:|---|`,
    ...r.taskRatios.map((t) => `| ${t.task} | ${usd(t.primaryMedian)} | ${usd(t.comparatorsMedian)} | ${fmtNum(t.ratio)} | ${t.excluded ? `left out: ${t.excluded.replace(/_/g, " ")}` : ""} |`),
  ];
}

function intervalText(r: AnalysisResult): string {
  if (!r.interval) return "not computed";
  const i = r.interval;
  return `[${fmtNum(i.lower)}, ${fmtNum(i.upper)}]`;
}

export function reportMarkdown(s: StudyResult): string {
  const L: string[] = [];
  const m = s.main;
  if (s.notAResult) {
    L.push(`# ${NOT_A_RESULT}`, "", `This report was made with --incomplete. Not every scheduled attempt has a valid record. Nothing here is a finding.`, "");
  }
  L.push(`# TypeORM cost study: analysis report`, "");
  L.push(`## Verdict: ${m.decision.verdict}${s.notAResult ? ` (${NOT_A_RESULT})` : ""}`, "");
  L.push(`- All three tests significant (p ≤ ${ALPHA}): ${m.decision.allSignificant ? "yes" : "no"}`);
  L.push(`- Headline ratio: ${fmtNum(m.headline)} (${m.decision.headlineAtLeastThreshold ? "at least" : "below"} ${LARGE_GAP_RATIO})`);
  L.push(`- 95% bootstrap interval: ${intervalText(m)}; upper end ${m.decision.upperBelowThreshold ? "below" : "not below"} ${LARGE_GAP_RATIO}`);
  for (const n of m.decision.notes) L.push(`- ${n}`);
  L.push("", `Rule (docs/DESIGN.md §9, as amended): Large gap if all three tests are significant, the headline ratio is ${LARGE_GAP_RATIO} or more and the interval's upper end is ${LARGE_GAP_RATIO} or more; No large gap if the interval's upper end is below ${LARGE_GAP_RATIO}; otherwise Inconclusive.`, "");

  L.push(`## Tests`, "", `Stratified by task. Within each task, TypeORM's and the comparator's attempts are ranked together (mid-ranks; never-pass ranks last). Statistic: sum over tasks of TypeORM's rank sum.`, "", ...testsTable(m), "");
  L.push(`## Effect size`, "", ...ratioTable(m), "");
  L.push(`Headline (median of the task ratios kept): **${fmtNum(m.headline)}**. Interval: ${intervalText(m)}` +
    (m.interval ? `, ${m.interval.resamples} resamples, seed ${m.interval.seed}; ${m.interval.infiniteResamples} resamples had an infinite headline, ${m.interval.undefinedResamples} had none (counted as infinite).` : "."), "");
  if (m.excludedTasks.length) L.push(`Tasks left out of the ratio: ${m.excludedTasks.map((e) => `task ${e.task} (${e.reason.replace(/_/g, " ")})`).join(", ")}.`, "");

  L.push(`## Sensitivity analyses`, "", `Fixed in advance. None of them can change the verdict above.`, "");
  L.push(`| Analysis | n | p vs Prisma | p vs Drizzle ORM | p vs Kysely | Headline | Interval | Verdict this data would give |`, `|---|---:|---:|---:|---:|---:|---|---|`);
  const row = (label: string, r: AnalysisResult) => {
    const p = (c: string) => fmtP(r.tests.find((t) => t.comparator === c)!.p);
    return `| ${label} | ${r.n} | ${p("prisma")} | ${p("drizzle")} | ${p("kysely")} | ${fmtNum(r.headline)} | ${intervalText(r)} | ${r.decision.verdict} |`;
  };
  L.push(row("**Main analysis**", m));
  for (const x of s.sensitivities) L.push(x.ran && x.result ? row(x.description, x.result) : `| ${x.description} | — | — | — | — | — | — | not run: ${x.why} |`);
  L.push("");

  L.push(`## Voids`, "", `Attempts run for the scheduled slots, sentinels excluded. A void attempt is counted once per rule it breaks, so the rule columns can add up to more than the void count.`, "");
  L.push(`| Tool | Attempts | Void | ${VOID_RULES.join(" | ")} |`, `|---|---:|---:|${VOID_RULES.map(() => "---:").join("|")}|`);
  for (const v of s.voidTable) L.push(`| ${name(v.tool)} | ${v.attempts} | ${v.voids} | ${VOID_RULES.map((r) => v.byRule[r] ?? 0).join(" | ")} |`);
  L.push("");
  if (s.voidList.length) {
    L.push(`| Attempt | Sentinel | Latest | Reasons |`, `|---|---|---|---|`);
    for (const v of s.voidList) L.push(`| ${v.attemptId} | ${v.sentinel ? "yes" : ""} | ${v.latest ? "yes" : "no"} | ${v.reasons.map((r) => `${r.rule}: ${r.detail}`).join("; ").replace(/\|/g, "\\|")} |`);
    L.push("");
  }

  const st = s.sentinels;
  L.push(`## Sentinels and sessions`, "", `Median sentinel cost ${usd(st.median)}; a session is flagged below ${usd(st.low)} or above ${usd(st.high)}.`, "");
  L.push(`| Session | Opening sentinel | Closing sentinel | Attempts | Flagged | Reasons |`, `|---:|---:|---:|---:|---|---|`);
  for (const x of st.sessions) L.push(`| ${x.session} | ${usd(x.open?.cost)} | ${usd(x.close?.cost)} | ${x.slots.length} | ${x.flagged ? "yes" : "no"} | ${x.reasons.join("; ")} |`);
  L.push("", `Flagged sessions: ${st.flagged.length ? st.flagged.join(", ") : "none"}.`, "");

  L.push(`## Descriptive tables`, "", `No test and no ranking. Costs in US dollars. Tokens summed over models, per attempt. "Web" counts attempts with any search or fetch.`, "");
  L.push(`| Tool | Task | n | Unaided pass | Recovered pass | Never | Median cost to pass (passers) | Median total cost | Median input tok | Median output tok | Median cache-read tok | Median agent min | Median responses | Searches | Fetches | Web | Voids |`);
  L.push(`|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`);
  for (const d of s.descriptive) {
    L.push(`| ${name(d.tool)} | ${d.task} | ${d.attempts} | ${d.passedUnaided} | ${d.passedRecovered} | ${d.neverPassed} | ${usd(d.medianCostToPass)} | ${usd(d.medianTotalCost)} | ${fmtNum(d.medianInputTokens, 0)} | ${fmtNum(d.medianOutputTokens, 0)} | ${fmtNum(d.medianCacheReadTokens, 0)} | ${fmtNum(d.medianAgentWallMin, 1)} | ${fmtNum(d.medianModelResponses, 0)} | ${d.webSearches} | ${d.webFetches} | ${d.attemptsWithWebUse} | ${d.voidsInSlot} |`);
  }
  L.push("", `### Installed tool versions`, "", `| Tool | Package | Versions (attempts) |`, `|---|---|---|`);
  for (const v of s.toolVersions) L.push(`| ${name(v.tool)} | ${v.package} | ${Object.entries(v.versions).map(([k, n]) => `${k} (${n})`).join(", ")} |`);
  L.push("");

  L.push(`## Every attempt`, "", `![every attempt](attempts.svg)`, "");
  L.push(`| Slot | Block | Tool | Task | Rep | Session | Voids before | Cost to pass |`, `|---:|---:|---|---:|---:|---:|---:|---:|`);
  for (const x of s.slots) L.push(`| ${x.slot} | ${x.block} | ${name(x.tool)} | ${x.task} | ${x.rep} | ${x.session ?? "—"} | ${x.voids} | ${x.valid ? usd(x.costToPass) : "no valid record"} |`);
  L.push("");

  const c = s.completeness;
  L.push(`## Checks and deviations`, "");
  L.push(`- Schedule seed ${s.schedule.seed}.`);
  L.push(`- Missing slots: ${c.missing.length}. Latest record void: ${c.voidLatest.length}. Running: ${c.running.length}.`);
  L.push(`- Slots re-run although the earlier record was not void: ${c.rerunWithoutVoid.length ? c.rerunWithoutVoid.join(", ") : "none"}.`);
  L.push(`- Attempts outside the schedule: ${c.unscheduled.length ? c.unscheduled.join(", ") : "none"}.`);
  L.push(`- Attempts that started outside every session: ${st.outsideSessions.length ? st.outsideSessions.join(", ") : "none"}.`);
  L.push(`- Run-order deviations: ${s.orderDeviations.length ? s.orderDeviations.join("; ") : "none"}.`);
  L.push(`- Paths ignored (not in the run-log layout): ${s.ignoredPaths.length ? s.ignoredPaths.join(", ") : "none"}.`);
  L.push("");
  return L.join("\n");
}

export function writeReport(s: StudyResult, outDir: string): string[] {
  fs.mkdirSync(outDir, { recursive: true });
  const files = {
    "report.json": toJson(s.notAResult ? { stamp: NOT_A_RESULT, ...s } : s),
    "report.md": reportMarkdown(s),
    "attempts.svg": attemptsSvg(s),
  };
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(outDir, f), text);
  return Object.keys(files).map((f) => path.join(outDir, f));
}
