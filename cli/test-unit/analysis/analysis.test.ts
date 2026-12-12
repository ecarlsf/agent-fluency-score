import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, bootstrapHeadline, decideVerdict, headlineOf, taskRatio, type Observation } from "../../src/analysis/analysis.js";
import { TASKS, TOOLS, type Tool } from "../../src/analysis/constants.js";

const p = (a: number, b: number, c: number) => [
  { comparator: "prisma", p: a }, { comparator: "drizzle", p: b }, { comparator: "kysely", p: c },
];

test("verdict: Large gap needs all three significant and headline >= 1.5", () => {
  assert.equal(decideVerdict(p(0.01, 0.02, 0.03), 1.6, 2.4).verdict, "Large gap");
  // boundaries: p = 0.05 is significant, headline exactly 1.5 counts
  assert.equal(decideVerdict(p(0.05, 0.05, 0.05), 1.5, 2.0).verdict, "Large gap");
});

test("verdict: one test not significant is not a Large gap", () => {
  const d = decideVerdict(p(0.01, 0.02, 0.0501), 1.9, 2.6);
  assert.equal(d.verdict, "Inconclusive");
  assert.equal(d.allSignificant, false);
});

test("verdict: No large gap when the upper end is below 1.5", () => {
  const d = decideVerdict(p(0.3, 0.5, 0.2), 1.1, 1.4999);
  assert.equal(d.verdict, "No large gap");
  assert.equal(d.notes.length, 1);
});

test("verdict: upper end exactly 1.5 is not below 1.5", () => {
  assert.equal(decideVerdict(p(0.3, 0.5, 0.2), 1.1, 1.5).verdict, "Inconclusive");
});

test("verdict: significant tests but interval below 1.5 reports a smaller gap", () => {
  const d = decideVerdict(p(0.01, 0.01, 0.01), 1.3, 1.45);
  assert.equal(d.verdict, "No large gap");
  assert.ok(d.notes.some((n) => n.includes("smaller gap")));
});

test("verdict: Inconclusive when significant but headline below 1.5 and upper not below", () => {
  assert.equal(decideVerdict(p(0.01, 0.01, 0.01), 1.4, 1.9).verdict, "Inconclusive");
});

test("verdict: significant, headline >= 1.5 but upper end below 1.5 is Inconclusive, with the reason", () => {
  const d = decideVerdict(p(0.01, 0.01, 0.01), 1.5, 1.49);
  assert.equal(d.verdict, "Inconclusive");
  assert.ok(d.notes.some((n) => n.includes("rows disagree")));
});

test("verdict: Large gap needs the upper end at least 1.5 (exactly 1.5 counts)", () => {
  assert.equal(decideVerdict(p(0.01, 0.01, 0.01), 1.6, 1.5).verdict, "Large gap");
  assert.equal(decideVerdict(p(0.01, 0.01, 0.01), 1.6, null).verdict, "Inconclusive");
});

test("verdict: no headline and an infinite upper end is Inconclusive", () => {
  const d = decideVerdict(p(0.01, 0.01, 0.01), null, Infinity);
  assert.equal(d.verdict, "Inconclusive");
});

test("verdict: a missing p (NaN) is not significant", () => {
  assert.equal(decideVerdict(p(NaN, 0.01, 0.01), 2, 3).verdict, "Inconclusive");
});

test("task ratio and headline with infinite medians", () => {
  // TypeORM: 3 of 5 never pass -> median infinite; comparators finite -> ratio infinite
  assert.equal(taskRatio(1, [1, 2, Infinity, Infinity, Infinity], [1, 1, 1]).ratio, Infinity);
  // comparators' median infinite, TypeORM finite -> 0
  assert.equal(taskRatio(1, [1, 2, 3], [Infinity, Infinity, 1]).ratio, 0);
  // both infinite -> left out
  const both = taskRatio(1, [Infinity, Infinity, 1], [Infinity, Infinity, 2]);
  assert.equal(both.ratio, null);
  assert.equal(both.excluded, "both_infinite");
  // headline = median of kept ratios; an infinite ratio sorts last
  assert.equal(headlineOf([1, null, 2, Infinity, 3]), 2.5);
  assert.equal(headlineOf([null, null]), null);
  assert.equal(headlineOf([Infinity, Infinity, 1]), Infinity);
});

function grid(f: (tool: Tool, task: number, rep: number) => number): Observation[] {
  const out: Observation[] = [];
  for (const task of TASKS) for (const tool of TOOLS) for (let rep = 1; rep <= 5; rep++) out.push({ tool, task, rep, cost: f(tool, task, rep) });
  return out;
}

test("analyze: a clear 2x gap gives Large gap", () => {
  const obs = grid((tool, task, rep) => (tool === "typeorm" ? 2 : 1) * task * (1 + rep / 100));
  const r = analyze(obs, { bootstrapResamples: 2000 });
  for (const t of r.tests) assert.equal(t.p, 1 / 252 ** 5);
  assert.ok(Math.abs(r.headline! - 2) < 1e-9);
  assert.equal(r.decision.verdict, "Large gap");
});

test("analyze: identical tools give No large gap", () => {
  const obs = grid((_tool, task, rep) => task * (1 + rep / 100));
  const r = analyze(obs, { bootstrapResamples: 2000 });
  assert.equal(r.headline, 1);
  assert.ok(r.interval!.upper < 1.5);
  assert.equal(r.decision.verdict, "No large gap");
});

test("analyze: a task where both medians are infinite is left out and reported", () => {
  const obs = grid((tool, task, rep) => (task === 3 && rep <= 3 ? Infinity : (tool === "typeorm" ? 2 : 1) * (1 + rep / 100)));
  const r = analyze(obs, { skipBootstrap: true });
  assert.deepEqual(r.excludedTasks, [{ task: 3, reason: "both_infinite" }]);
  assert.equal(r.taskRatios.filter((x) => x.ratio !== null).length, 4);
});

test("analyze: a removed task is not analysed", () => {
  const obs = grid((tool) => (tool === "typeorm" ? 2 : 1));
  const r = analyze(obs, { tasks: [1, 2, 4, 5], skipBootstrap: true });
  assert.equal(r.taskRatios.length, 4);
  assert.equal(r.n, 80);
});

test("bootstrap: same seed gives the same interval; another seed may not", () => {
  const obs = grid((tool, task, rep) => (tool === "typeorm" ? 1.6 : 1) * task * Math.exp(((rep * 37 + task * 11 + TOOLS.indexOf(tool) * 5) % 13) / 13 - 0.5));
  const a = analyze(obs, { bootstrapResamples: 3000, bootstrapSeed: 42 });
  const b = analyze(obs, { bootstrapResamples: 3000, bootstrapSeed: 42 });
  const c = analyze(obs, { bootstrapResamples: 3000, bootstrapSeed: 43 });
  assert.deepEqual(a.interval, b.interval);
  assert.notDeepEqual([a.interval!.lower, a.interval!.upper], [c.interval!.lower, c.interval!.upper]);
});

test("bootstrap: resamples with no headline count as infinite", () => {
  // One task. Every attempt never passes except one TypeORM attempt: most resamples leave the task out.
  const byTask = new Map<number, Map<Tool, number[]>>();
  for (const t of [1]) byTask.set(t, new Map(TOOLS.map((tool) => [tool, tool === "typeorm" ? [1, Infinity, Infinity, Infinity, Infinity] : [Infinity, Infinity, Infinity, Infinity, Infinity]])));
  const iv = bootstrapHeadline(byTask, [1], 1000, 5, 0.95);
  assert.ok(iv.undefinedResamples > 900);
  // A resample is finite only when TypeORM's median is finite (ratio 0, comparators all infinite).
  assert.equal(iv.infiniteResamples, iv.undefinedResamples);
  assert.equal(iv.upper, Infinity);
});
