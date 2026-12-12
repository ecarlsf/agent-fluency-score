/**
 * Statistics for the primary analysis (docs/DESIGN.md §9). No dependencies.
 *
 * Costs are numbers; a never-pass is Infinity. Infinity sorts after every finite number and ties with other
 * Infinity values, so "never-pass ranks worst, ties share mid-ranks" and "counts as infinite in medians" both
 * follow from ordinary arithmetic on Infinity.
 */
import { Rng } from "./prng.js";

/** Numeric ascending comparison. Infinity is largest; NaN is rejected. */
function cmp(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertNoNaN(xs: number[]) {
  for (const x of xs) if (Number.isNaN(x)) throw new Error("NaN in data");
}

/** Ranks 1..n of the values, ties sharing the mean of the ranks they span (mid-ranks). */
export function midRanks(values: number[]): number[] {
  assertNoNaN(values);
  const idx = values.map((_, i) => i).sort((i, j) => cmp(values[i], values[j]) || i - j);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && values[idx[j + 1]] === values[idx[i]]) j++;
    const mid = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) ranks[idx[k]] = mid;
    i = j + 1;
  }
  return ranks;
}

/**
 * Median. Even count: mean of the two middle values, so a middle Infinity gives Infinity.
 * Empty input: NaN (the caller reports the empty cell).
 */
export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  assertNoNaN(values);
  const s = [...values].sort(cmp);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** One stratum of a two-sample comparison: the primary tool's values (x) and the comparator's (y). */
export interface Stratum {
  label: string;
  x: number[];
  y: number[];
}

export interface StratumStat {
  label: string;
  nX: number;
  nY: number;
  /** Sum of the x values' mid-ranks within the stratum. */
  rankSumX: number;
  /** Number of ways to choose which nX of the stratum's values carry the x label. */
  assignments: number;
}

export interface PermutationResult {
  /** Sum over strata of the x rank sums. Large means x costs more. */
  statistic: number;
  /** One-sided p: share of relabellings whose statistic is at least the observed one. */
  p: number;
  method: "exact" | "monte_carlo";
  /** Exact: the number of relabellings (product over strata). Monte Carlo: the number of random relabellings. */
  permutations: number;
  strata: StratumStat[];
}

function binom(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/** Every k-subset sum of `vals` (as integers), as a map sum -> count. */
function subsetSumDistribution(vals: number[], k: number): Map<number, number> {
  const out = new Map<number, number>();
  const n = vals.length;
  const rec = (start: number, left: number, acc: number) => {
    if (left === 0) { out.set(acc, (out.get(acc) ?? 0) + 1); return; }
    for (let i = start; i <= n - left; i++) rec(i + 1, left - 1, acc + vals[i]);
  };
  rec(0, k, 0);
  return out;
}

/**
 * Stratified one-sided permutation test (rank-sum statistic with mid-ranks).
 *
 * Within each stratum the x and y values are pooled and ranked (mid-ranks for ties, Infinity last). The statistic
 * is the sum over strata of the x values' rank sums. Under the null, labels are exchangeable within each stratum
 * and independent across strata. p = P(statistic >= observed).
 *
 * Exact when every stratum has at most `exactLimit` label assignments: the stratum distributions are enumerated
 * and convolved. Doubled ranks are integers, so the convolution is exact; counts stay below 2^53 for this design
 * (252^5 ≈ 1.0e12). Otherwise Monte Carlo with `mcPermutations` relabellings from `mcSeed`, p = (1 + hits)/(1 + M).
 */
export function stratifiedPermutationTest(
  strata: Stratum[],
  opts: { exactLimit: number; mcPermutations: number; mcSeed: number },
): PermutationResult {
  const used = strata.filter((s) => s.x.length > 0 && s.y.length > 0);
  const stats: StratumStat[] = [];
  const doubled: { ranks2: number[]; k: number; obs2: number }[] = [];
  for (const s of strata) {
    const pooled = [...s.x, ...s.y];
    const r = midRanks(pooled);
    const rankSumX = r.slice(0, s.x.length).reduce((a, b) => a + b, 0);
    stats.push({ label: s.label, nX: s.x.length, nY: s.y.length, rankSumX, assignments: binom(pooled.length, s.x.length) });
    if (used.includes(s)) doubled.push({ ranks2: r.map((v) => Math.round(v * 2)), k: s.x.length, obs2: Math.round(rankSumX * 2) });
  }
  const statistic = stats.filter((_, i) => used.includes(strata[i])).reduce((a, s) => a + s.rankSumX, 0);
  const obs2 = doubled.reduce((a, d) => a + d.obs2, 0);
  if (doubled.length === 0) return { statistic, p: NaN, method: "exact", permutations: 0, strata: stats };

  const exact = stats.every((s) => s.assignments <= opts.exactLimit);
  if (exact) {
    let dist = new Map<number, number>([[0, 1]]);
    for (const d of doubled) {
      const sd = subsetSumDistribution(d.ranks2, d.k);
      const next = new Map<number, number>();
      for (const [a, ca] of dist) for (const [b, cb] of sd) next.set(a + b, (next.get(a + b) ?? 0) + ca * cb);
      dist = next;
    }
    let total = 0;
    let hits = 0;
    for (const [v, c] of dist) { total += c; if (v >= obs2) hits += c; }
    return { statistic, p: hits / total, method: "exact", permutations: total, strata: stats };
  }

  const rng = new Rng(opts.mcSeed);
  let hits = 0;
  for (let m = 0; m < opts.mcPermutations; m++) {
    let sum = 0;
    for (const d of doubled) {
      const perm = rng.shuffle([...d.ranks2]);
      for (let i = 0; i < d.k; i++) sum += perm[i];
    }
    if (sum >= obs2) hits++;
  }
  return { statistic, p: (1 + hits) / (1 + opts.mcPermutations), method: "monte_carlo", permutations: opts.mcPermutations, strata: stats };
}

export type RatioExclusion = "both_infinite" | "zero_over_zero" | "empty_cell";

/**
 * Ratio of two medians, as the design defines it:
 * - both finite, denominator > 0: a / b
 * - numerator infinite, denominator finite: Infinity
 * - numerator finite, denominator infinite: 0
 * - both infinite: no ratio; the task is left out and reported ("both_infinite")
 * - denominator 0: Infinity if the numerator is above 0; no ratio if both are 0 ("zero_over_zero")
 * - either median undefined because its cell is empty: no ratio ("empty_cell")
 */
export function medianRatio(a: number, b: number): { ratio: number | null; excluded: RatioExclusion | null } {
  if (Number.isNaN(a) || Number.isNaN(b)) return { ratio: null, excluded: "empty_cell" };
  if (a === Infinity && b === Infinity) return { ratio: null, excluded: "both_infinite" };
  if (a === Infinity) return { ratio: Infinity, excluded: null };
  if (b === Infinity) return { ratio: 0, excluded: null };
  if (b === 0) return a > 0 ? { ratio: Infinity, excluded: null } : { ratio: null, excluded: "zero_over_zero" };
  return { ratio: a / b, excluded: null };
}

/**
 * Percentile of sorted values by the inverse empirical distribution function (no interpolation):
 * the value at 1-based position ceil(q * n). Infinity values sort last and can be returned.
 */
export function percentileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = Math.min(n, Math.max(1, Math.ceil(q * n - 1e-9)));
  return sorted[pos - 1];
}
