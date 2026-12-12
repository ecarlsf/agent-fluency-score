/**
 * Builds a simulated runs/v2 tree by following the session rule (nextAction) step by step, as an operator would,
 * writing a fake attempt record for each step. Used for the end-to-end check and its tests. Never real data.
 */
import { type Tool } from "./constants.js";
import { makeAttempt, writeAttempt, type FakeSpec } from "./fake-record.js";
import { Rng } from "./prng.js";
import { makeSchedule, nextAction, type Schedule } from "./schedule.js";
import { judgeRuns, slotStates } from "./study.js";

export interface SimTreeOptions {
  seed: number;
  scheduleSeed: number;
  /** TypeORM's cost scale relative to the comparators. */
  trueRatio: number;
  sigma: number;
  nonPass: number;
  /** Probability that an attempt is voided (then re-run). Void kinds rotate through the five rules. */
  voidRate: number;
  /** Scheduled attempts per session before the operator ends it. */
  sessionSize: number;
  /** Multiply the cost of these sentinel numbers (1-based) to force a flag. */
  sentinelCostFactor?: Record<number, number>;
  /** Stop after this many steps (to leave the tree incomplete). */
  maxSteps?: number;
}

const VOID_KINDS = ["service", "silence", "model", "isolation", "harness", "fault"] as const;

export function buildSimTree(root: string, o: SimTreeOptions): { schedule: Schedule; steps: string[] } {
  const schedule = makeSchedule(o.scheduleSeed);
  const rng = new Rng(o.seed);
  const steps: string[] = [];
  let clock = Date.UTC(2027, 1, 1, 8, 0, 0);
  let inSession = 0;
  let voidKind = 0;
  const taskEffect = [0.7, 0.9, 1.0, 1.2, 1.4];
  const scale: Record<Tool, number> = { prisma: 1 / 1.1, drizzle: 1, kysely: 1.1, typeorm: o.trueRatio };

  const spec = (tool: Tool, task: number, rep: number, sentinelNo?: number): FakeSpec => {
    const fail = rng.float() < o.nonPass;
    const z = rng.normal();
    let total = 1.5 * taskEffect[task - 1] * scale[tool] * Math.exp(o.sigma * z);
    if (sentinelNo !== undefined) total *= o.sentinelCostFactor?.[sentinelNo] ?? 1;
    const cycles = fail ? 3 : rng.int(3); // 0..2 recovery cycles for a pass
    const n = cycles + 1;
    const costs = Array.from({ length: n }, (_, i) => +(total * (i === 0 ? 0.7 : 0.3 / Math.max(1, n - 1))).toFixed(4));
    const durationsMs = costs.map((c) => Math.round(Math.max(60_000, (c / 1.5) * 15 * 60_000)));
    const s: FakeSpec = {
      tool, task, rep, startMs: clock, costs, passAt: fail ? null : n, durationsMs,
      webSearches: rng.int(3), webFetches: rng.int(2), toolVersion: tool === "typeorm" ? "0.3.20" : "1.0.0",
    };
    if (rng.float() < o.voidRate) {
      const k = VOID_KINDS[voidKind++ % VOID_KINDS.length];
      if (k === "service") Object.assign(s, { costs: [costs[0]], durationsMs: [durationsMs[0]], passAt: null, errorResult: { invocation: 1, text: "API Error: 529 Overloaded" } });
      if (k === "silence") s.silence = { invocation: 1, ms: 7 * 60_000 };
      if (k === "model") s.model = "claude-sonnet-5-5";
      if (k === "isolation") s.isolationVoids = ["agent configuration changed outside the allowlist"];
      if (k === "fault") Object.assign(s, { costs: [costs[0], null], durationsMs: [durationsMs[0], durationsMs[0]], passAt: null });
      if (k === "harness") Object.assign(s, { costs: [costs[0]], durationsMs: [durationsMs[0]], passAt: null, harnessError: true });
    }
    return s;
  };

  const run = (tool: Tool, task: number, rep: number, sentinelNo?: number) => {
    const s = spec(tool, task, rep, sentinelNo);
    const a = makeAttempt(s);
    writeAttempt(root, a);
    clock = Date.parse(a.record.endedAt) + 2 * 60_000;
  };

  for (let i = 0; i < (o.maxSteps ?? 10_000); i++) {
    const { slots, sentinels } = slotStates(schedule, judgeRuns(root));
    const act = nextAction(schedule, slots, sentinels, inSession >= o.sessionSize);
    steps.push(act.kind);
    if (act.kind === "done") break;
    if (act.kind === "wait") throw new Error(act.message);
    if (act.kind === "open_session") { inSession = 0; clock += 6 * 3600_000; run(act.tool, act.task, act.rep, act.sentinel); }
    else if (act.kind === "close_session" || act.kind === "rerun_sentinel") run(act.tool, act.task, act.rep, act.sentinel);
    else { inSession++; run(act.slot.tool, act.slot.task, act.slot.rep); }
  }
  return { schedule, steps };
}
