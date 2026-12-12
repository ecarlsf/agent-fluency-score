import { test } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { readTranscripts, type AttemptFields } from "../../src/analysis/records.js";
import { classifyVoid, isPinnedModel } from "../../src/analysis/voids.js";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
function judge(name: string) {
  const dir = path.join(FIX, name);
  const record: AttemptFields = JSON.parse(fs.readFileSync(path.join(dir, "attempt.json"), "utf-8"));
  return classifyVoid(record, readTranscripts({ record, dir }));
}
const rules = (name: string) => [...new Set(judge(name).map((r) => r.rule))];

for (const name of ["pass-unaided", "pass-recovered", "never-pass", "cap-reached", "agent-error-not-service", "silence-under-limit", "pinned-model-dated"]) {
  test(`not void: ${name}`, () => assert.deepEqual(judge(name), []));
}

test("void: rate-limit error in a result", () => assert.deepEqual(rules("void-rate-limit"), ["service_error"]));
test("void: more than 5 minutes with no transcript line while open", () => assert.deepEqual(rules("void-silence"), ["silence"]));
test("void: main model is not the pinned one", () => assert.deepEqual(rules("void-wrong-model"), ["wrong_model"]));
test("void: isolation check in isolation.checks.voids", () => {
  const r = judge("void-isolation");
  assert.deepEqual(r.map((x) => x.rule), ["isolation"]);
  assert.match(r[0].detail, /repository/);
});
test("void: ran with no isolation (host test default)", () => assert.deepEqual(rules("no-isolation"), ["isolation"]));
test("void: harness error", () => assert.deepEqual(rules("void-harness-error"), ["harness_failure"]));
test("void: record still running", () => assert.ok(rules("running").includes("harness_failure")));
test("void: transcript missing", () => assert.deepEqual(rules("transcript-missing"), ["harness_failure"]));

test("void: invocation killed with no result event and no cap", () => assert.deepEqual(rules("void-killed-no-cap"), ["invocation_fault"]));
test("void: process exited non-zero with no result event and no cap", () => assert.deepEqual(rules("void-process-error"), ["invocation_fault"]));
test("void: endReason missing_cost", () => assert.deepEqual(rules("void-missing-cost"), ["invocation_fault"]));
test("void: endReason no_session", () => assert.deepEqual(rules("void-no-session"), ["invocation_fault"]));
test("void: a recovery invocation's main model differs although the attempt's main model is pinned", () => {
  const r = judge("void-recovery-model");
  assert.deepEqual(r.map((x) => x.rule), ["wrong_model"]);
  assert.match(r[0].detail, /invocation 2 main model claude-haiku-5-5/);
});
test("not void: a cap reached is a non-pass (cap-reached fixture: no result event, capKind set)", () => {
  const dir = path.join(FIX, "cap-reached");
  const record: AttemptFields = JSON.parse(fs.readFileSync(path.join(dir, "attempt.json"), "utf-8"));
  assert.equal(record.invocations[1].exitReason, "cap_reached");
  assert.equal(record.invocations[1].resultSubtype, null);
  assert.deepEqual(classifyVoid(record, readTranscripts({ record, dir })), []);
});
test("killed with no result but a cap recorded is not an invocation fault", () => {
  const dir = path.join(FIX, "void-killed-no-cap");
  const record: AttemptFields = JSON.parse(fs.readFileSync(path.join(dir, "attempt.json"), "utf-8"));
  record.invocations[1].capKind = "wallclock";
  assert.deepEqual(classifyVoid(record, readTranscripts({ record, dir })), []);
});

test("a successful result that mentions a rate limit is not a void", () => {
  const dir = path.join(FIX, "pass-unaided");
  const record: AttemptFields = JSON.parse(fs.readFileSync(path.join(dir, "attempt.json"), "utf-8"));
  record.invocations[0].resultText = "Done. I added retry logic for rate limit errors.";
  assert.deepEqual(classifyVoid(record, readTranscripts({ record, dir })), []);
});

test("silence is measured only while an invocation is open", () => {
  const record = { invocations: [{ index: 1, transcriptFile: "x" }], model: { observed: "claude-opus-5-5" }, isolation: { name: "container", testDefault: false, preflightOk: true, checks: { voids: [], report: null, savedWorkspace: null } }, status: "finished", outcome: { harnessError: false, endReason: "passed_unaided" }, harnessError: null, verifications: [] } as unknown as AttemptFields;
  const t = (m: number) => Date.UTC(2027, 0, 1, 0, m);
  const lines = [
    { tMs: t(0), harness: "invocation_start" }, { tMs: t(4) }, { tMs: t(8) }, { tMs: t(9), harness: "invocation_end" },
    { tMs: t(30) }, // after the end: not open
  ];
  assert.deepEqual(classifyVoid(record, new Map([["x", lines]])), []);
  const longer = [{ tMs: t(0), harness: "invocation_start" }, { tMs: t(5) + 1 }, { tMs: t(6), harness: "invocation_end" }];
  assert.deepEqual(classifyVoid(record, new Map([["x", longer]])).map((r) => r.rule), ["silence"]);
  const exactly = [{ tMs: t(0), harness: "invocation_start" }, { tMs: t(5) }, { tMs: t(6), harness: "invocation_end" }];
  assert.deepEqual(classifyVoid(record, new Map([["x", exactly]])), [], "exactly 5 minutes is not more than 5 minutes");
});

test("pinned model matching", () => {
  assert.ok(isPinnedModel("claude-opus-5-5"));
  assert.ok(isPinnedModel("claude-opus-5-5-20261101"));
  assert.ok(!isPinnedModel("claude-opus-5-5-fast"));
  assert.ok(!isPinnedModel("claude-sonnet-5-5"));
});
