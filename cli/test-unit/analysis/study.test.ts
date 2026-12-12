import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { writeReport, NOT_A_RESULT } from "../../src/analysis/report.js";
import { buildSimTree } from "../../src/analysis/sim-tree.js";
import { IncompleteDataError, runStudy } from "../../src/analysis/study.js";
import { makeAttempt, writeAttempt } from "../../src/analysis/fake-record.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "afs-analysis-"));
const quick = { bootstrapResamples: 500 };

test("end to end: the session rule builds a complete tree and the report runs", () => {
  const root = tmp();
  const { schedule, steps } = buildSimTree(root, { seed: 1, scheduleSeed: 77, trueRatio: 1.9, sigma: 0.3, nonPass: 0.1, voidRate: 0.08, sessionSize: 25, sentinelCostFactor: { 4: 3 } });
  assert.equal(steps.at(-1), "done");
  assert.ok(steps.includes("rerun_void"));
  const r = runStudy({ runsRoot: root, schedule, analysis: quick });
  assert.equal(r.notAResult, false);
  assert.equal(r.main.n, 100);
  assert.ok(r.voidList.length > 0);
  assert.ok(r.sentinels.flagged.includes(2), "sentinel 4 closes session 2 at 3x cost");
  assert.deepEqual(r.sentinels.outsideSessions, []);
  assert.deepEqual(r.completeness.rerunWithoutVoid, []);
  assert.deepEqual(r.orderDeviations, []);
  assert.equal(r.sensitivities.length, 4);
  const vs = r.sensitivities.find((s) => s.name === "voids_as_non_passes")!;
  const voidSlots = r.slots.filter((s) => s.voids > 0).length;
  assert.ok(voidSlots > 0);
  // In that sensitivity analysis every slot with a void counts as a never-pass.
  assert.equal(vs.result!.n, 100);
  const out = path.join(root, "report");
  const files = writeReport(r, out);
  assert.equal(files.length, 3);
  assert.ok(!fs.readFileSync(path.join(out, "report.md"), "utf-8").includes(NOT_A_RESULT));
  assert.match(fs.readFileSync(path.join(out, "attempts.svg"), "utf-8"), /^<svg/);
});

test("refuses to report on incomplete data, and --incomplete stamps NOT A RESULT", () => {
  const root = tmp();
  const { schedule } = buildSimTree(root, { seed: 2, scheduleSeed: 78, trueRatio: 1, sigma: 0.3, nonPass: 0.1, voidRate: 0, sessionSize: 30, maxSteps: 40 });
  assert.throws(() => runStudy({ runsRoot: root, schedule, analysis: quick }), (e: unknown) => e instanceof IncompleteDataError && /Refusing to report/.test(e.message) && /--incomplete/.test(e.message));
  const r = runStudy({ runsRoot: root, schedule, incomplete: true, analysis: quick });
  assert.equal(r.notAResult, true);
  const out = path.join(root, "report");
  writeReport(r, out);
  assert.match(fs.readFileSync(path.join(out, "report.md"), "utf-8"), /^# NOT A RESULT/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf-8")).stamp, NOT_A_RESULT);
  assert.match(fs.readFileSync(path.join(out, "attempts.svg"), "utf-8"), /NOT A RESULT/);
});

test("refuses when the latest record of a slot is void", () => {
  const root = tmp();
  const { schedule } = buildSimTree(root, { seed: 3, scheduleSeed: 79, trueRatio: 1, sigma: 0.3, nonPass: 0, voidRate: 0, sessionSize: 200 });
  const s = schedule.slots[10];
  writeAttempt(root, makeAttempt({ tool: s.tool, task: s.task, rep: s.rep, startMs: Date.UTC(2027, 5, 1), costs: [1], passAt: 1, model: "claude-sonnet-5-5" }));
  try {
    runStudy({ runsRoot: root, schedule, analysis: quick });
    assert.fail("should refuse");
  } catch (e) {
    assert.ok(e instanceof IncompleteDataError);
    assert.deepEqual(e.completeness.voidLatest, [`${s.tool}/task${s.task}/rep${s.rep}`]);
    // re-running a valid slot is listed as a deviation
    assert.deepEqual(e.completeness.rerunWithoutVoid, [`${s.tool}/task${s.task}/rep${s.rep}`]);
  }
});

test("sensitivity: a named defective task is removed; none named means not run", () => {
  const root = tmp();
  const { schedule } = buildSimTree(root, { seed: 4, scheduleSeed: 80, trueRatio: 1.5, sigma: 0.3, nonPass: 0.1, voidRate: 0, sessionSize: 200 });
  const a = runStudy({ runsRoot: root, schedule, analysis: quick });
  assert.equal(a.sensitivities.find((s) => s.name === "defective_task_removed")!.ran, false);
  const b = runStudy({ runsRoot: root, schedule, defectiveTasks: [3], analysis: quick });
  const d = b.sensitivities.find((s) => s.name === "defective_task_removed")!;
  assert.equal(d.result!.n, 80);
  assert.deepEqual(d.result!.taskRatios.map((t) => t.task), [1, 2, 4, 5]);
  // the main verdict never depends on the sensitivity analyses
  assert.deepEqual(a.main, b.main);
});

test("unaided-only sensitivity counts recovered passes as never-pass", () => {
  const root = tmp();
  const { schedule } = buildSimTree(root, { seed: 5, scheduleSeed: 81, trueRatio: 1, sigma: 0.3, nonPass: 0, voidRate: 0, sessionSize: 200 });
  const r = runStudy({ runsRoot: root, schedule, analysis: quick });
  const recovered = r.descriptive.filter((d) => d.task !== "all").reduce((s, d) => s + d.passedRecovered, 0);
  assert.ok(recovered > 0);
  const u = r.sensitivities.find((s) => s.name === "unaided_only")!.result!;
  assert.equal(u.n, 100);
});
