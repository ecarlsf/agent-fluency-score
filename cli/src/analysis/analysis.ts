/**
 * The primary analysis and the verdict (docs/DESIGN.md §8, §9).
 *
 * Input: one observation per analysed attempt, cost to pass in US dollars, Infinity for an attempt that never
 * passed. Output: the three tests, the per-task ratios, the headline ratio, its bootstrap interval and the verdict.
 * The same function runs on the real data, on each sensitivity data set and in the simulation.
 */
import {
  ALPHA, BOOTSTRAP_RESAMPLES, BOOTSTRAP_SEED, COMPARATORS, EXACT_LIMIT_PER_STRATUM, INTERVAL_LEVEL,
  LARGE_GAP_RATIO, MONTE_CARLO_PERMUTATIONS, MONTE_CARLO_SEED, PRIMARY_TOOL, TASKS, TOOLS, type Tool,
} from "./constants.js";
import { Rng } from "./prng.js";
import {
  median, medianRatio, percentileSorted, stratifiedPermutationTest, type PermutationResult, type RatioExclusion,
} from "./stats.js";

export interface Observation {
  tool: Tool;
  task: number;
  rep: number;
  /** Cost to pass in US dollars. Infinity: never passed. */
  cost: number;
}

export interface AnalysisOptions {
  tasks?: readonly number[];
  bootstrapResamples?: number;
  bootstrapSeed?: number;
  alpha?: number;
  threshold?: number;
  level?: number;
  /** Skip the bootstrap (interval reported as null). Used only by unit tests of other parts. */
  skipBootstrap?: boolean;
}

export interface TestResult extends PermutationResult {
  comparator: Tool;
  significant: boolean;
}

export interface TaskRatio {
  task: number;
  primaryMedian: number;
  comparatorsMedian: number;
  ratio: number | null;
  excluded: RatioExclusion | null;
}

export type Verdict = "Large gap" | "No large gap" | "Inconclusive";

export interface Interval {
  lower: number;
  upper: number;
  resamples: number;
  seed: number;
  /** Resamples in which every task was left out, so no headline existed. Counted as +Infinity. */
  undefinedResamples: number;
  /** Resamples whose headline was +Infinity (including the undefined ones). */
  infiniteResamples: number;
}

export interface VerdictDecision {
  verdict: Verdict;
  allSignificant: boolean;
  headlineAtLeastThreshold: boolean;
  upperBelowThreshold: boolean;
  /** Plain-words notes the report must print with the verdict. */
  notes: string[];
}

export interface AnalysisResult {
  n: number;
  cellSizes: Record<string, number>;
  tests: TestResult[];
  taskRatios: TaskRatio[];
  /** Tasks left out of the ratio, with the reason. */
  excludedTasks: { task: number; reason: RatioExclusion }[];
  headline: number | null;
  interval: Interval | null;
  decision: VerdictDecision;
}

function cells(obs: Observation[], tasks: readonly number[]): Map<number, Map<Tool, number[]>> {
  const m = new Map<number, Map<Tool, number[]>>();
  for (const t of tasks) m.set(t, new Map(TOOLS.map((tool) => [tool, [] as number[]])));
  const sorted = [...obs].sort((a, b) => a.task - b.task || TOOLS.indexOf(a.tool) - TOOLS.indexOf(b.tool) || a.rep - b.rep);
  for (const o of sorted) {
    const c = m.get(o.task);
    if (!c) continue; // task not analysed (removed)
    if (Number.isNaN(o.cost) || o.cost < 0) throw new Error(`bad cost ${o.cost} for ${o.tool} task ${o.task} rep ${o.rep}`);
    c.get(o.tool)!.push(o.cost);
  }
  return m;
}

/** Ratio for one task: primary median over the pooled comparators' median. */
export function taskRatio(task: number, primary: number[], pooled: number[]): TaskRatio {
  const a = median(primary);
  const b = median(pooled);
  const { ratio, excluded } = medianRatio(a, b);
  return { task, primaryMedian: a, comparatorsMedian: b, ratio, excluded };
}

/** Headline: the median of the task ratios that are not left out. Null when every task is left out. */
export function headlineOf(ratios: (number | null)[]): number | null {
  const kept = ratios.filter((r): r is number => r !== null);
  return kept.length === 0 ? null : median(kept);
}

/**
 * The verdict table (§9, as amended):
 *   Large gap    all three tests significant (p <= alpha), headline >= threshold, and upper end >= threshold
 *   No large gap upper end of the interval < threshold
 *   Inconclusive anything else
 * If all three tests are significant and the headline is at least the threshold but the upper end is below it,
 * the two rows disagree; the design rules this Inconclusive, and the report says why.
 */
export function decideVerdict(
  tests: { comparator: string; p: number }[],
  headline: number | null,
  upper: number | null,
  alpha = ALPHA,
  threshold = LARGE_GAP_RATIO,
): VerdictDecision {
  const allSignificant = tests.length === COMPARATORS.length && tests.every((t) => Number.isFinite(t.p) && t.p <= alpha);
  const headlineAtLeastThreshold = headline !== null && headline >= threshold;
  const upperKnown = upper !== null && !Number.isNaN(upper);
  const upperBelowThreshold = upperKnown && upper! < threshold;
  const notes: string[] = [];
  let verdict: Verdict;
  if (allSignificant && headlineAtLeastThreshold && upperBelowThreshold) {
    verdict = "Inconclusive";
    notes.push(`The rows disagree: all three tests are significant and the headline is at least ${threshold}, but the interval's upper end is below ${threshold}. The design rules this Inconclusive.`);
  } else if (allSignificant && headlineAtLeastThreshold && upperKnown) {
    verdict = "Large gap";
  } else if (upperBelowThreshold) {
    verdict = "No large gap";
    notes.push(`A gap of ${threshold} times or more is ruled out. This does not mean there is no gap.`);
    if (allSignificant) {
      notes.push(`All three tests are significant: there is a smaller gap. Headline ratio ${headline === null ? "none" : headline.toFixed(3)}.`);
    }
  } else {
    verdict = "Inconclusive";
  }
  if (headline === null) notes.push("Every task was left out of the ratio, so there is no headline figure.");
  return { verdict, allSignificant, headlineAtLeastThreshold, upperBelowThreshold, notes };
}

/**
 * Percentile bootstrap of the headline ratio. Each resample draws, with replacement, as many attempts as each
 * (tool, task) cell holds, from that cell only. Draw order: resample, then task ascending, then tool in TOOLS
 * order, then attempt. A resample in which every task is left out has no headline; it is counted as +Infinity
 * (it cannot rule out a large gap). Interval ends: the inverse empirical distribution at 2.5% and 97.5%.
 */
export function bootstrapHeadline(
  byTask: Map<number, Map<Tool, number[]>>,
  tasks: readonly number[],
  resamples: number,
  seed: number,
  level: number,
): Interval {
  const rng = new Rng(seed);
  const comparators = TOOLS.filter((t) => t !== PRIMARY_TOOL);
  const prim = tasks.map((t) => Float64Array.from(byTask.get(t)!.get(PRIMARY_TOOL)!));
  const comp = tasks.map((t) => comparators.map((c) => Float64Array.from(byTask.get(t)!.get(c)!)));
  const primBuf = prim.map((a) => new Float64Array(a.length));
  const poolBuf = comp.map((cs) => new Float64Array(cs.reduce((n, a) => n + a.length, 0)));
  const ratioBuf = new Float64Array(tasks.length);
  const heads = new Float64Array(resamples);
  let undef = 0;
  const med = (s: Float64Array): number => {
    const n = s.length;
    if (n === 0) return NaN;
    s.sort();
    return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };
  for (let r = 0; r < resamples; r++) {
    let kept = 0;
    for (let ti = 0; ti < tasks.length; ti++) {
      // Draw in TOOLS order: comparators and the primary tool interleave as TOOLS lists them.
      let pi = 0;
      let ci = 0;
      for (const tool of TOOLS) {
        if (tool === PRIMARY_TOOL) {
          const src = prim[ti];
          for (let k = 0; k < src.length; k++) primBuf[ti][k] = src[rng.int(src.length)];
        } else {
          const src = comp[ti][ci++];
          for (let k = 0; k < src.length; k++) poolBuf[ti][pi++] = src[rng.int(src.length)];
        }
      }
      const { ratio } = medianRatio(med(primBuf[ti]), med(poolBuf[ti]));
      if (ratio !== null) ratioBuf[kept++] = ratio;
    }
    if (kept === 0) { heads[r] = Infinity; undef++; continue; }
    const k = ratioBuf.subarray(0, kept);
    heads[r] = med(k);
  }
  heads.sort();
  const tail = (1 - level) / 2;
  let inf = 0;
  for (let i = 0; i < heads.length; i++) if (heads[i] === Infinity) inf++;
  return {
    lower: percentileSorted(heads, tail),
    upper: percentileSorted(heads, 1 - tail),
    resamples,
    seed,
    undefinedResamples: undef,
    infiniteResamples: inf,
  };
}

export function analyze(obs: Observation[], opts: AnalysisOptions = {}): AnalysisResult {
  const tasks = opts.tasks ?? TASKS;
  const alpha = opts.alpha ?? ALPHA;
  const threshold = opts.threshold ?? LARGE_GAP_RATIO;
  const byTask = cells(obs, tasks);

  const cellSizes: Record<string, number> = {};
  for (const t of tasks) for (const tool of TOOLS) cellSizes[`${tool}/task${t}`] = byTask.get(t)!.get(tool)!.length;

  const tests: TestResult[] = COMPARATORS.map((c) => {
    const res = stratifiedPermutationTest(
      tasks.map((t) => ({ label: `task${t}`, x: byTask.get(t)!.get(PRIMARY_TOOL)!, y: byTask.get(t)!.get(c)! })),
      { exactLimit: EXACT_LIMIT_PER_STRATUM, mcPermutations: MONTE_CARLO_PERMUTATIONS, mcSeed: MONTE_CARLO_SEED },
    );
    return { ...res, comparator: c, significant: Number.isFinite(res.p) && res.p <= alpha };
  });

  const taskRatios = tasks.map((t) => {
    const c = byTask.get(t)!;
    return taskRatio(t, c.get(PRIMARY_TOOL)!, COMPARATORS.flatMap((tool) => c.get(tool)!));
  });
  const excludedTasks = taskRatios.filter((r) => r.excluded !== null).map((r) => ({ task: r.task, reason: r.excluded! }));
  const headline = headlineOf(taskRatios.map((r) => r.ratio));

  const interval = opts.skipBootstrap
    ? null
    : bootstrapHeadline(byTask, tasks, opts.bootstrapResamples ?? BOOTSTRAP_RESAMPLES, opts.bootstrapSeed ?? BOOTSTRAP_SEED, opts.level ?? INTERVAL_LEVEL);

  const decision = decideVerdict(tests, headline, interval ? interval.upper : null, alpha, threshold);
  return { n: obs.filter((o) => tasks.includes(o.task)).length, cellSizes, tests, taskRatios, excludedTasks, headline, interval, decision };
}
