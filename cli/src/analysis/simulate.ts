/**
 * Simulation of the test and verdict rule (docs/DESIGN.md §9, "What this design can detect").
 *
 * Generates the 100 analysed attempts under stated assumptions and runs the real analysis (analyze) on them.
 *
 * Model, per attempt of tool k on task t:
 *   never passes with probability nonPass (the same for every tool), otherwise
 *   cost = baseCost * taskEffect[t] * toolScale[k] * exp(sigma * Z),  Z standard normal.
 *   toolScale: Prisma 1/spread, Drizzle ORM 1, Kysely spread, TypeORM trueRatio.
 * So TypeORM's cost distribution is the middle comparator's, scaled by trueRatio, and the comparators sit
 * symmetrically around it (on the log scale) at a spread of ×spread.
 */
import { analyze, type Observation, type Verdict } from "./analysis.js";
import { REPS, TASKS, TOOLS, type Tool } from "./constants.js";
import { Rng } from "./prng.js";

export interface SimAssumptions {
  trueRatio: number;
  /** Within-cell standard deviation of log cost. */
  sigma: number;
  nonPass: number;
  /** Comparators at baseCost/spread, baseCost, baseCost*spread. */
  spread: number;
  /** Multiplier per task (5 values); all 1 for no task effect. */
  taskEffect: number[];
  baseCost: number;
}

export function simulateObservations(a: SimAssumptions, rng: Rng): Observation[] {
  const scale: Record<Tool, number> = { prisma: 1 / a.spread, drizzle: 1, kysely: a.spread, typeorm: a.trueRatio };
  const obs: Observation[] = [];
  // Fixed draw order: task, tool, rep; two draws per attempt (pass/fail, then cost) so streams stay aligned.
  for (const task of TASKS) for (const tool of TOOLS) for (const rep of REPS) {
    const u = rng.float();
    const z = rng.normal();
    const cost = u < a.nonPass ? Infinity : a.baseCost * a.taskEffect[task - 1] * scale[tool] * Math.exp(a.sigma * z);
    obs.push({ tool, task, rep, cost });
  }
  return obs;
}

export interface SimCellResult {
  assumptions: SimAssumptions;
  runs: number;
  seed: number;
  counts: Record<Verdict, number>;
  /** Runs in which all three tests were significant. */
  allSignificant: number;
  /** Runs in which the interval's upper end was below 1.5. */
  upperBelow: number;
  medianHeadline: number;
}

export function simulateCell(a: SimAssumptions, runs: number, seed: number, bootstrapResamples?: number): SimCellResult {
  const rng = new Rng(seed);
  const counts: Record<Verdict, number> = { "Large gap": 0, "No large gap": 0, Inconclusive: 0 };
  let allSig = 0;
  let upperBelow = 0;
  const heads: number[] = [];
  for (let r = 0; r < runs; r++) {
    const res = analyze(simulateObservations(a, rng), bootstrapResamples ? { bootstrapResamples } : {});
    counts[res.decision.verdict]++;
    if (res.decision.allSignificant) allSig++;
    if (res.decision.upperBelowThreshold) upperBelow++;
    heads.push(res.headline ?? Infinity);
  }
  heads.sort((x, y) => x - y);
  const mid = heads.length % 2 ? heads[(heads.length - 1) / 2] : (heads[heads.length / 2 - 1] + heads[heads.length / 2]) / 2;
  return { assumptions: a, runs, seed, counts, allSignificant: allSig, upperBelow, medianHeadline: mid };
}
