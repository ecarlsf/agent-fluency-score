import { test } from "node:test";
import assert from "node:assert/strict";
import type { LoadedAttempt } from "../../src/analysis/records.js";
import { analyseSentinels } from "../../src/analysis/sentinels.js";

const at = (h: number) => new Date(Date.UTC(2027, 1, 1, h)).toISOString();
function sentinel(k: number, cost: number | null, hour: number, latest = true): LoadedAttempt {
  return {
    tool: "drizzle", task: 1, rep: 1000 + k, sentinel: true, latest, dir: "",
    record: { attemptId: `s${k}${latest ? "" : "-old"}`, startedAt: at(hour), outcome: { costUsd: cost } } as any,
  };
}
function main(task: number, hour: number): LoadedAttempt {
  return { tool: "prisma", task, rep: 1, sentinel: false, latest: true, dir: "", record: { attemptId: `m${task}`, startedAt: at(hour), outcome: {} } as any };
}

test("flagging: below half or above twice the median of all sentinels", () => {
  // costs 1, 1, 1, 1, 0.4, 1, 1, 2.5 -> median 1; low 0.5, high 2
  const costs = [1, 1, 1, 1, 0.4, 1, 1, 2.5];
  const s = costs.map((c, i) => sentinel(i + 1, c, i * 3));
  const r = analyseSentinels(s, () => false, [main(1, 1), main(2, 7), main(3, 13)]);
  assert.equal(r.median, 1);
  assert.deepEqual(r.flagged, [3, 4]);
  assert.match(r.sessions[2].reasons[0], /below half/);
  assert.match(r.sessions[3].reasons[0], /above twice/);
  assert.deepEqual(r.sessions[0].slots, ["prisma/task1/rep1"]);
  assert.deepEqual(r.sessions[1].slots, ["prisma/task2/rep1"]);
  assert.deepEqual(r.sessions[2].slots, ["prisma/task3/rep1"]);
});

test("flagging: exactly half and exactly twice are not flagged", () => {
  // costs 1, 1, 0.5, 2 -> median 1
  const s = [1, 1, 0.5, 2].map((c, i) => sentinel(i + 1, c, i));
  assert.deepEqual(analyseSentinels(s, () => false, []).flagged, []);
});

test("void sentinels are left out of the median, and a session whose sentinel is still void is flagged", () => {
  const s = [sentinel(1, 1, 0), sentinel(2, 100, 1), sentinel(3, 1, 2), sentinel(4, 1, 3)];
  const r = analyseSentinels(s, (a) => a.rep === 1002, []);
  assert.equal(r.median, 1);
  assert.deepEqual(r.flagged, [1]);
  assert.match(r.sessions[0].reasons[0], /void/);
});

test("a session with no closing sentinel is flagged and still collects its attempts", () => {
  const r = analyseSentinels([sentinel(1, 1, 0)], () => false, [main(1, 2)]);
  assert.deepEqual(r.flagged, [1]);
  assert.deepEqual(r.sessions[0].slots, ["prisma/task1/rep1"]);
});

test("an attempt before the first sentinel is outside every session", () => {
  const r = analyseSentinels([sentinel(1, 1, 5), sentinel(2, 1, 9)], () => false, [main(1, 2)]);
  assert.deepEqual(r.outsideSessions, ["prisma/task1/rep1"]);
});

test("session start uses the earliest record in the opening sentinel's folder (a voided first try counts)", () => {
  const s = [sentinel(1, 1, 4), sentinel(1, 1, 2, false), sentinel(2, 1, 9)];
  const r = analyseSentinels(s, (a) => !a.latest, [main(1, 3)]);
  assert.deepEqual(r.sessions[0].slots, ["prisma/task1/rep1"]);
});
