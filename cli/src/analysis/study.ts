/**
 * From runs/v2 to every number in the report: completeness check, voids, sessions, main analysis,
 * sensitivity analyses and descriptive tables (docs/DESIGN.md §6, §8, §9).
 */
import fs from "fs";
import path from "path";
import { analyze, type AnalysisOptions, type AnalysisResult, type Observation } from "./analysis.js";
import { PINNED_MODEL, TASKS, TOOLS, TOOL_PACKAGES, type Tool } from "./constants.js";
import { loadRuns, readTranscripts, slotKey, type LoadedAttempt } from "./records.js";
import { checkSchedule, type Schedule, type SlotState } from "./schedule.js";
import { analyseSentinels, type SentinelReport } from "./sentinels.js";
import { median } from "./stats.js";
import { classifyVoid, type VoidReason } from "./voids.js";

export interface JudgedAttempt {
  attempt: LoadedAttempt;
  reasons: VoidReason[];
  void: boolean;
}

export interface Judged {
  all: JudgedAttempt[];
  ignoredPaths: string[];
}

export function judgeRuns(runsRoot: string, pinnedModel = PINNED_MODEL): Judged {
  const { attempts, ignored } = loadRuns(runsRoot);
  const all = attempts.map((a) => {
    const reasons = classifyVoid(a.record, readTranscripts(a), { pinnedModel });
    return { attempt: a, reasons, void: reasons.length > 0 };
  });
  return { all, ignoredPaths: ignored };
}

/** Slot state for the session rule. "running": status running; void/valid by the void rules. */
export function slotStates(schedule: Schedule, judged: Judged): { slots: SlotState[]; sentinels: SlotState[] } {
  const latest = new Map(judged.all.filter((j) => j.attempt.latest).map((j) => [slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep), j]));
  const stateOf = (j: JudgedAttempt | undefined): SlotState["state"] =>
    !j ? "none" : j.attempt.record.status === "running" && !j.attempt.record.endedAt ? "running" : j.void ? "void" : "valid";
  const slots = schedule.slots.map((s) => ({ tool: s.tool, task: s.task, rep: s.rep, state: stateOf(latest.get(slotKey(s.tool, s.task, s.rep))) }));
  const sentinels = judged.all.filter((j) => j.attempt.sentinel && j.attempt.latest)
    .map((j) => ({ tool: j.attempt.tool, task: j.attempt.task, rep: j.attempt.rep, state: stateOf(j) }));
  return { slots, sentinels };
}

/** Primary outcome of one record: cost to pass, or Infinity if it never passed (§8). Reads outcome.passed, outcome.costToPass. */
export function costToPass(a: LoadedAttempt): number {
  const o = a.record.outcome;
  return o.passed === true && o.costToPass !== null ? o.costToPass : Infinity;
}

/**
 * Unaided cost (sensitivity 4): the first invocation's cost if the attempt passed unaided, else Infinity.
 * Reads outcome.unaided and invocations[0].costUsd.
 */
export function unaidedCost(a: LoadedAttempt): number {
  const inv = a.record.invocations?.[0];
  return a.record.outcome.unaided === "pass" && inv && inv.costUsd !== null ? inv.costUsd : Infinity;
}

export interface SlotRow {
  slot: number;
  block: number;
  tool: Tool;
  task: number;
  rep: number;
  attemptId: string | null;
  /** Latest record is present and not void. */
  valid: boolean;
  /** Number of void records for this slot (latest and previous). */
  voids: number;
  costToPass: number | null; // null when not valid; Infinity serialised as "never"
  session: number | null;
}

export interface Completeness {
  complete: boolean;
  missing: string[];
  voidLatest: string[];
  running: string[];
  /** Slots re-run although the earlier record was not void (a deviation). */
  rerunWithoutVoid: string[];
  /** Attempts in tool/task/rep directories that are neither scheduled slots nor sentinels. */
  unscheduled: string[];
}

export function checkCompleteness(schedule: Schedule, judged: Judged): Completeness {
  const c: Completeness = { complete: false, missing: [], voidLatest: [], running: [], rerunWithoutVoid: [], unscheduled: [] };
  const scheduled = new Set(schedule.slots.map((s) => slotKey(s.tool, s.task, s.rep)));
  for (const s of schedule.slots) {
    const key = slotKey(s.tool, s.task, s.rep);
    const recs = judged.all.filter((j) => slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep) === key);
    const latest = recs.find((j) => j.attempt.latest);
    if (!latest) c.missing.push(key);
    else if (latest.attempt.record.status === "running") c.running.push(key);
    else if (latest.void) c.voidLatest.push(key);
    if (recs.some((j) => !j.attempt.latest && !j.void)) c.rerunWithoutVoid.push(key);
  }
  for (const j of judged.all) {
    const key = slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep);
    if (!j.attempt.sentinel && !scheduled.has(key) && !c.unscheduled.includes(key)) c.unscheduled.push(key);
  }
  c.complete = c.missing.length === 0 && c.voidLatest.length === 0 && c.running.length === 0;
  return c;
}

export interface Sensitivity {
  name: string;
  description: string;
  ran: boolean;
  why?: string;
  result: AnalysisResult | null;
}

export interface DescriptiveRow {
  tool: Tool;
  task: number | "all";
  attempts: number;
  passedUnaided: number;
  passedRecovered: number;
  neverPassed: number;
  passRate: number;
  medianCostToPass: number | null; // among attempts that passed
  medianTotalCost: number | null; // all attempts, outcome.costUsd
  medianInputTokens: number | null;
  medianOutputTokens: number | null;
  medianCacheReadTokens: number | null;
  medianAgentWallMin: number | null;
  medianModelResponses: number | null;
  webSearches: number;
  webFetches: number;
  attemptsWithWebUse: number;
  voidsInSlot: number;
}

export interface StudyResult {
  generatedBy: string;
  notAResult: boolean;
  runsRoot: string;
  schedule: { seed: number; problems: string[] };
  completeness: Completeness;
  voidList: { attemptId: string; tool: Tool; task: number; rep: number; sentinel: boolean; latest: boolean; costUsd: number | null; reasons: VoidReason[] }[];
  voidTable: { tool: Tool; attempts: number; voids: number; byRule: Record<string, number> }[];
  sentinels: SentinelReport;
  slots: SlotRow[];
  main: AnalysisResult;
  sensitivities: Sensitivity[];
  descriptive: DescriptiveRow[];
  toolVersions: { tool: Tool; package: string; versions: Record<string, number> }[];
  orderDeviations: string[];
  ignoredPaths: string[];
}

function med(xs: number[]): number | null {
  return xs.length === 0 ? null : median(xs);
}

export function describe(rows: { tool: Tool; task: number; a: LoadedAttempt; voids: number }[]): DescriptiveRow[] {
  const out: DescriptiveRow[] = [];
  const groups: { tool: Tool; task: number | "all" }[] = [];
  for (const tool of TOOLS) { for (const task of TASKS) groups.push({ tool, task }); groups.push({ tool, task: "all" }); }
  for (const g of groups) {
    const rs = rows.filter((r) => r.tool === g.tool && (g.task === "all" || r.task === g.task));
    const recs = rs.map((r) => r.a.record);
    const tok = (k: "inputTokens" | "outputTokens" | "cacheReadInputTokens") =>
      recs.map((r) => Object.values(r.totals?.tokensByModel ?? {}).reduce((s, m) => s + (m[k] ?? 0), 0));
    const passed = recs.filter((r) => r.outcome.passed === true && r.outcome.costToPass !== null);
    out.push({
      tool: g.tool,
      task: g.task,
      attempts: recs.length,
      passedUnaided: recs.filter((r) => r.outcome.unaided === "pass").length,
      passedRecovered: recs.filter((r) => r.outcome.recovered === "pass").length,
      neverPassed: recs.length - passed.length,
      passRate: recs.length === 0 ? NaN : passed.length / recs.length,
      medianCostToPass: med(passed.map((r) => r.outcome.costToPass!)),
      medianTotalCost: med(recs.map((r) => r.outcome.costUsd).filter((x): x is number => x !== null)),
      medianInputTokens: med(tok("inputTokens")),
      medianOutputTokens: med(tok("outputTokens")),
      medianCacheReadTokens: med(tok("cacheReadInputTokens")),
      medianAgentWallMin: med(recs.map((r) => r.totals.agentWallMs / 60000)),
      medianModelResponses: med(recs.map((r) => r.totals.modelResponses)),
      webSearches: recs.reduce((s, r) => s + (r.totals.webSearches ?? 0), 0),
      webFetches: recs.reduce((s, r) => s + (r.totals.webFetches ?? 0), 0),
      attemptsWithWebUse: recs.filter((r) => (r.totals.webSearches ?? 0) + (r.totals.webFetches ?? 0) > 0).length,
      voidsInSlot: rs.reduce((s, r) => s + r.voids, 0),
    });
  }
  return out;
}

export interface StudyOptions {
  runsRoot: string;
  schedule: Schedule;
  incomplete?: boolean;
  /** Tasks named defective after the freeze (sensitivity 3). */
  defectiveTasks?: number[];
  pinnedModel?: string;
  analysis?: AnalysisOptions;
}

export class IncompleteDataError extends Error {
  constructor(public completeness: Completeness) {
    super(
      [
        "Refusing to report: not every one of the 100 scheduled attempts has a finished, non-void record.",
        c("missing", completeness.missing),
        c("latest record void (re-run it)", completeness.voidLatest),
        c("still running or crashed", completeness.running),
        "Run with --incomplete to produce a report stamped NOT A RESULT.",
      ].filter(Boolean).join("\n"),
    );
  }
}
function c(label: string, xs: string[]) {
  return xs.length ? `  ${label} (${xs.length}): ${xs.slice(0, 20).join(", ")}${xs.length > 20 ? ", ..." : ""}` : "";
}

export function runStudy(o: StudyOptions): StudyResult {
  const schedule = o.schedule;
  const problems = checkSchedule(schedule);
  if (problems.length > 0) throw new Error(`The schedule is not sound:\n  ${problems.join("\n  ")}`);
  const judged = judgeRuns(o.runsRoot, o.pinnedModel);
  const completeness = checkCompleteness(schedule, judged);
  if (!completeness.complete && !o.incomplete) throw new IncompleteDataError(completeness);

  const key = (j: JudgedAttempt) => slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep);
  const slotOf = new Map(schedule.slots.map((s) => [slotKey(s.tool, s.task, s.rep), s]));
  const latestValid = judged.all.filter((j) => j.attempt.latest && !j.void && slotOf.has(key(j)) && j.attempt.record.status === "finished");
  const voidCount = (k: string) => judged.all.filter((j) => key(j) === k && j.void).length;

  // Sessions and sentinels
  const sentinels = analyseSentinels(
    judged.all.filter((j) => j.attempt.sentinel).map((j) => j.attempt),
    (a) => judged.all.find((j) => j.attempt === a)!.void,
    latestValid.map((j) => j.attempt),
  );
  const sessionOf = new Map<string, number>();
  for (const s of sentinels.sessions) for (const k of s.slots) sessionOf.set(k, s.session);

  // Main data set: latest non-void record of each scheduled slot.
  const mainObs: Observation[] = latestValid.map((j) => ({ tool: j.attempt.tool, task: j.attempt.task, rep: j.attempt.rep, cost: costToPass(j.attempt) }));
  const main = analyze(mainObs, o.analysis);

  const sensitivities: Sensitivity[] = [];
  // 1. Every void counted as a non-pass: a slot with any void record, latest or previous, is a never-pass.
  {
    const obs: Observation[] = schedule.slots.flatMap((s) => {
      const k = slotKey(s.tool, s.task, s.rep);
      if (voidCount(k) > 0) return [{ tool: s.tool, task: s.task, rep: s.rep, cost: Infinity }];
      const j = latestValid.find((x) => key(x) === k);
      return j ? [{ tool: s.tool, task: s.task, rep: s.rep, cost: costToPass(j.attempt) }] : [];
    });
    sensitivities.push({ name: "voids_as_non_passes", description: "Every void counted as a non-pass: a slot that had any void attempt is counted as never passing, whatever its re-run did.", ran: true, result: analyze(obs, o.analysis) });
  }
  // 2. Flagged sessions removed.
  {
    const flagged = new Set(sentinels.flagged);
    const obs = mainObs.filter((x) => !flagged.has(sessionOf.get(slotKey(x.tool, x.task, x.rep)) ?? -1));
    sensitivities.push({
      name: "flagged_sessions_removed",
      description: `Attempts run in a flagged session removed (sessions flagged: ${sentinels.flagged.length ? sentinels.flagged.join(", ") : "none"}).`,
      ran: true,
      result: analyze(obs, o.analysis),
    });
  }
  // 3. A task found defective after the freeze removed.
  {
    const bad = o.defectiveTasks ?? [];
    if (bad.length === 0) {
      sensitivities.push({ name: "defective_task_removed", description: "Any task found defective after the freeze removed.", ran: false, why: "No task was named defective (pass --defective-task N).", result: null });
    } else {
      const tasks = TASKS.filter((t) => !bad.includes(t));
      sensitivities.push({ name: "defective_task_removed", description: `Task(s) ${bad.join(", ")} removed as defective.`, ran: true, result: analyze(mainObs.filter((x) => tasks.includes(x.task as never)), { ...o.analysis, tasks }) });
    }
  }
  // 4. Unaided cost only, unaided failures as non-passes.
  {
    const obs: Observation[] = latestValid.map((j) => ({ tool: j.attempt.tool, task: j.attempt.task, rep: j.attempt.rep, cost: unaidedCost(j.attempt) }));
    sensitivities.push({ name: "unaided_only", description: "Unaided cost only: the first invocation's cost if it passed unaided, otherwise never-pass.", ran: true, result: analyze(obs, o.analysis) });
  }

  // Voids
  const voidList = judged.all.filter((j) => j.void).map((j) => ({
    attemptId: j.attempt.record.attemptId, tool: j.attempt.tool, task: j.attempt.task, rep: j.attempt.rep,
    sentinel: j.attempt.sentinel, latest: j.attempt.latest, costUsd: j.attempt.record.outcome?.costUsd ?? null, reasons: j.reasons,
  }));
  const voidTable = TOOLS.map((tool) => {
    const recs = judged.all.filter((j) => j.attempt.tool === tool && !j.attempt.sentinel);
    const byRule: Record<string, number> = {};
    for (const j of recs.filter((x) => x.void)) for (const r of new Set(j.reasons.map((x) => x.rule))) byRule[r] = (byRule[r] ?? 0) + 1;
    return { tool, attempts: recs.length, voids: recs.filter((x) => x.void).length, byRule };
  });

  const slots: SlotRow[] = schedule.slots.map((s) => {
    const k = slotKey(s.tool, s.task, s.rep);
    const j = latestValid.find((x) => key(x) === k);
    return {
      slot: s.slot, block: s.block, tool: s.tool, task: s.task, rep: s.rep,
      attemptId: j?.attempt.record.attemptId ?? null,
      valid: !!j,
      voids: voidCount(k),
      costToPass: j ? costToPass(j.attempt) : null,
      session: sessionOf.get(k) ?? null,
    };
  });

  const descriptive = describe(latestValid.map((j) => ({ tool: j.attempt.tool, task: j.attempt.task, a: j.attempt, voids: voidCount(key(j)) })));

  const toolVersions = TOOLS.flatMap((tool) => TOOL_PACKAGES[tool].map((pkg) => {
    const versions: Record<string, number> = {};
    for (const j of latestValid.filter((x) => x.attempt.tool === tool)) {
      const iv = j.attempt.record.installedVersions;
      const d = iv?.dependencies?.[pkg] ?? iv?.devDependencies?.[pkg];
      const v = d ? d.locked ?? `declared ${d.declared}` : "absent";
      versions[v] = (versions[v] ?? 0) + 1;
    }
    return { tool, package: pkg, versions };
  }));

  // Run order: the first record of each slot should start in schedule order.
  const orderDeviations: string[] = [];
  const firstStart = (k: string) => judged.all.filter((j) => key(j) === k).map((j) => j.attempt.record.startedAt).sort()[0];
  let prev: { slot: number; t: string } | null = null;
  for (const s of schedule.slots) {
    const t = firstStart(slotKey(s.tool, s.task, s.rep));
    if (!t) continue;
    if (prev && t < prev.t) orderDeviations.push(`slot ${s.slot} first started (${t}) before slot ${prev.slot} (${prev.t})`);
    prev = { slot: s.slot, t };
  }

  return {
    generatedBy: "cli/scripts/analysis/report.ts",
    notAResult: !completeness.complete,
    runsRoot: path.resolve(o.runsRoot),
    schedule: { seed: schedule.seed, problems },
    completeness,
    voidList,
    voidTable,
    sentinels,
    slots,
    main,
    sensitivities,
    descriptive,
    toolVersions,
    orderDeviations,
    ignoredPaths: judged.ignoredPaths,
  };
}

export function readSchedule(file: string): Schedule {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}
