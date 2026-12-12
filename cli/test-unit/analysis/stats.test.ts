import { test } from "node:test";
import assert from "node:assert/strict";
import { median, medianRatio, midRanks, percentileSorted, stratifiedPermutationTest } from "../../src/analysis/stats.js";

const EXACT = { exactLimit: 1_000_000, mcPermutations: 20_000, mcSeed: 7 };

test("mid-ranks: distinct values", () => {
  assert.deepEqual(midRanks([3, 1, 2]), [3, 1, 2]);
});

test("mid-ranks: ties share the mean of the ranks they span", () => {
  // sorted: 1, 2, 2, 5 -> ranks 1, 2.5, 2.5, 4
  assert.deepEqual(midRanks([2, 5, 1, 2]), [2.5, 4, 1, 2.5]);
});

test("mid-ranks: never-pass (Infinity) ranks worst and never-passes tie", () => {
  // 1, 4, inf, inf -> 1, 2, 3.5, 3.5
  assert.deepEqual(midRanks([Infinity, 1, Infinity, 4]), [3.5, 1, 3.5, 2]);
  assert.deepEqual(midRanks([Infinity, Infinity, Infinity]), [2, 2, 2]);
});

test("mid-ranks reject NaN", () => {
  assert.throws(() => midRanks([1, NaN]));
});

test("median: odd, even, infinite middle, empty", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([1, 2, Infinity]), 2);
  assert.equal(median([1, Infinity, Infinity]), Infinity);
  assert.equal(median([1, 2, Infinity, Infinity]), Infinity); // (2 + inf) / 2
  assert.equal(median([1, 2, 3, Infinity]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test("permutation p: one stratum by hand", () => {
  // x = {3, 4}, y = {1, 2}. Ranks of x: 3 + 4 = 7. Subsets of size 2 of {1,2,3,4}: sums 3,4,5,5,6,7. P(>=7) = 1/6.
  const r = stratifiedPermutationTest([{ label: "t", x: [3, 4], y: [1, 2] }], EXACT);
  assert.equal(r.statistic, 7);
  assert.equal(r.method, "exact");
  assert.equal(r.permutations, 6);
  assert.equal(r.p, 1 / 6);
});

test("permutation p: x cheaper gives p = 1", () => {
  const r = stratifiedPermutationTest([{ label: "t", x: [1, 2], y: [3, 4] }], EXACT);
  assert.equal(r.statistic, 3);
  assert.equal(r.p, 1);
});

test("permutation p: two strata are convolved", () => {
  // Each stratum alone has P(sum = 7) = 1/6 and is the maximum; jointly P(14) = 1/36.
  const s = { x: [3, 4], y: [1, 2] };
  const r = stratifiedPermutationTest([{ label: "a", ...s }, { label: "b", ...s }], EXACT);
  assert.equal(r.statistic, 14);
  assert.equal(r.permutations, 36);
  assert.equal(r.p, 1 / 36);
});

test("permutation p: ties and never-pass, by hand", () => {
  // pooled x = {inf, 2}, y = {1, inf}. Ranks: 1 -> 1, 2 -> 2, inf -> 3.5, 3.5. x rank sum = 5.5.
  // Subsets of size 2 of ranks {1, 2, 3.5, 3.5}: 3, 4.5, 4.5, 5.5, 5.5, 7. P(>= 5.5) = 3/6.
  const r = stratifiedPermutationTest([{ label: "t", x: [Infinity, 2], y: [1, Infinity] }], EXACT);
  assert.equal(r.statistic, 5.5);
  assert.equal(r.p, 0.5);
});

test("permutation p: ranks are within each stratum, not across", () => {
  // Stratum a is all cheap and stratum b all dear; within each, x is dearer. Same as two hand cases: 1/36.
  const r = stratifiedPermutationTest([
    { label: "a", x: [0.3, 0.4], y: [0.1, 0.2] },
    { label: "b", x: [30, 40], y: [10, 20] },
  ], EXACT);
  assert.equal(r.p, 1 / 36);
});

test("permutation p: 5 + 5 per stratum, 5 strata, complete separation", () => {
  const strata = [1, 2, 3, 4, 5].map((t) => ({ label: `task${t}`, x: [6, 7, 8, 9, 10], y: [1, 2, 3, 4, 5] }));
  const r = stratifiedPermutationTest(strata, EXACT);
  assert.equal(r.method, "exact");
  assert.equal(r.permutations, 252 ** 5);
  assert.equal(r.p, 1 / 252 ** 5);
});

test("permutation p: Monte Carlo fallback is seeded and close to exact", () => {
  const strata = [{ label: "t", x: [3, 4, 9], y: [1, 2, 5, 6] }];
  const exact = stratifiedPermutationTest(strata, EXACT);
  const mc1 = stratifiedPermutationTest(strata, { ...EXACT, exactLimit: 1 });
  const mc2 = stratifiedPermutationTest(strata, { ...EXACT, exactLimit: 1 });
  assert.equal(mc1.method, "monte_carlo");
  assert.equal(mc1.p, mc2.p);
  assert.ok(Math.abs(mc1.p - exact.p) < 0.01, `${mc1.p} vs ${exact.p}`);
});

test("ratio of medians with infinite and zero medians", () => {
  assert.deepEqual(medianRatio(3, 2), { ratio: 1.5, excluded: null });
  assert.deepEqual(medianRatio(Infinity, 2), { ratio: Infinity, excluded: null });
  assert.deepEqual(medianRatio(2, Infinity), { ratio: 0, excluded: null });
  assert.deepEqual(medianRatio(Infinity, Infinity), { ratio: null, excluded: "both_infinite" });
  assert.deepEqual(medianRatio(2, 0), { ratio: Infinity, excluded: null });
  assert.deepEqual(medianRatio(0, 0), { ratio: null, excluded: "zero_over_zero" });
  assert.deepEqual(medianRatio(NaN, 1), { ratio: null, excluded: "empty_cell" });
});

test("percentile: inverse empirical distribution, no interpolation", () => {
  const xs = Array.from({ length: 10000 }, (_, i) => i + 1); // 1..10000
  assert.equal(percentileSorted(xs, 0.025), 250);
  assert.equal(percentileSorted(xs, 0.975), 9750);
  assert.equal(percentileSorted([1, 2, 3, Infinity], 0.975), Infinity);
  assert.equal(percentileSorted([5], 0.5), 5);
});
