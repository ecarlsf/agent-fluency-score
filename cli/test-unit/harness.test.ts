import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { runAttempt, assertWorkRootOutsideRepo, createWorkspace, recoveryPrompt, type AttemptOptions } from "../src/harness/attempt.js";
import { parseModelUsage, StreamSession, sumCosts, toOwnUsage, type InvocationResult, type ModelUsage } from "../src/harness/agent.js";
import { StubAgent, assistantEvent, resultEvent, type StubInvocation } from "../src/harness/stub-agent.js";
import { buildClaudeArgs } from "../src/harness/claude-agent.js";
import { defaultCleanFailureOutput, FAILURE_OUTPUT_MAX_CHARS } from "../src/harness/isolation.js";
import { postgresReachable } from "../src/harness/db.js";
import { readInstalledVersions } from "../src/harness/tools.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const starterDir = path.join(here, "fixtures/starter");
const testsDir = path.join(here, "fixtures/tests");
const pg = postgresReachable();
const needsPg = pg ? {} : { skip: "PostgreSQL is not reachable" };

// Real sample: the modelUsage and top-level usage fields of TypeORM run 3, task 2
// (runs/v1.0/orm/typeorm/benchmark-cycles.json). Top-level output_tokens is 45; modelUsage has 16077.
const REAL_MODEL_USAGE = {
  "claude-opus-4-6": {
    inputTokens: 29, outputTokens: 16077, cacheReadInputTokens: 2780975, cacheCreationInputTokens: 115787,
    webSearchRequests: 0, costUSD: 2.51622625, contextWindow: 200000, maxOutputTokens: 32000,
  },
};
const REAL_TOP_LEVEL_USAGE = { input_tokens: 3, cache_creation_input_tokens: 2259, cache_read_input_tokens: 122453, output_tokens: 45 };

function tmp(label: string): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `afs-${label}-`));
}

function inv(opts: { value?: string; cost: number; id: string; hang?: boolean }): StubInvocation {
  return {
    files: opts.value !== undefined ? { "value.txt": opts.value } : {},
    hang: opts.hang,
    events: [
      assistantEvent({ id: `${opts.id}-a`, tools: [{ name: "Write" }] }),
      assistantEvent({ id: `${opts.id}-b`, tools: [{ name: "Bash" }] }),
      ...(opts.hang ? [] : [resultEvent({ costUsd: opts.cost, sessionId: "sess-1" })]),
    ].map((e: any) => ({ ...e, session_id: "sess-1" })),
  };
}

function baseOpts(agent: StubAgent): AttemptOptions & { cleanup: () => void } {
  const workRoot = tmp("work");
  const runsRoot = tmp("runs");
  return {
    category: "orm", tool: "fixture", taskId: 1, rep: 1, taskPrompt: "Do the task.",
    model: "stub-model", effort: "high", agent, starterDir, repoRoot, workRoot, runsRoot, testsDir,
    wallClockMs: 20_000, verifyTimeouts: { appStartMs: 15_000, defaultPhaseMs: 15_000 },
    cleanup: () => { fs.rmSync(workRoot, { recursive: true, force: true }); fs.rmSync(runsRoot, { recursive: true, force: true }); },
  };
}

const attemptFile = (runsRoot: string) => path.join(runsRoot, "orm/fixture/task1/rep1/attempt.json");
const readAttempt = (runsRoot: string) => JSON.parse(fs.readFileSync(attemptFile(runsRoot), "utf-8"));

describe("attempt flow with the stub agent", () => {
  test("passes unaided", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ id: "m1", value: "42", cost: 1.25 })] });
    const o = baseOpts(agent);
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.unaided, "pass");
      assert.equal(rec.outcome.recovered, "n/a");
      assert.equal(rec.outcome.cyclesUsed, 0);
      assert.equal(rec.outcome.costToPass, 1.25);
      assert.equal(rec.outcome.capReached, false);
      assert.equal(rec.outcome.endReason, "passed_unaided");
      assert.deepEqual(rec.verifications[0].steps.map((s) => s.name),
        ["stop_processes", "db_reset", "db_setup", "build", "start_app", "tests", "tests", "restart_app", "tests"]);
      const onDisk = readAttempt(o.runsRoot);
      assert.equal(onDisk.status, "finished");
      assert.equal(onDisk.attemptId, rec.attemptId);
      assert.equal(onDisk.model.requested, "stub-model");
      assert.equal(onDisk.agent.cliVersion, "stub-1.0.0");
      assert.equal(onDisk.agent.effort, "high");
      assert.equal(onDisk.totals.modelResponses, 2);
      assert.deepEqual(onDisk.totals.toolCalls, { Write: 1, Bash: 1 });
      assert.ok(fs.existsSync(path.join(o.runsRoot, "orm/fixture/task1/rep1/transcript-inv1.jsonl")));
      assert.ok(onDisk.environment.postgres);
    } finally { o.cleanup(); }
  });

  test("fails, then recovers on cycle 2", needsPg, async () => {
    const agent = new StubAgent({ invocations: [
      inv({ id: "a", value: "41", cost: 1.0 }),
      inv({ id: "b", value: "40", cost: 0.5 }),
      inv({ id: "c", value: "42", cost: 0.25 }),
    ] });
    const o = baseOpts(agent);
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.unaided, "fail");
      assert.equal(rec.outcome.recovered, "pass");
      assert.equal(rec.outcome.cyclesUsed, 2);
      assert.equal(rec.outcome.costUsd, 1.75);
      assert.equal(rec.outcome.costToPass, 1.75);
      assert.equal(rec.invocations.length, 3);
      assert.equal(rec.invocations[2].kind, "recovery");
      // each invocation's own cost, and the running total the agent reported
      assert.deepEqual(rec.invocations.map((i) => i.costUsd), [1, 0.5, 0.25]);
      assert.deepEqual(rec.invocations.map((i) => i.reportedCostUsd), [1, 1.5, 1.75]);
      // the recovery text was cleaned: no absolute workspace path is sent back
      assert.ok(agent.prompts[1].includes("expected 42"));
      assert.ok(!agent.prompts[1].includes(rec.workspace.path));
      assert.ok(agent.prompts[1].includes("<path>/"));
    } finally { o.cleanup(); }
  });

  test("never passes: three recovery cycles, then stops", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ id: "a", value: "1", cost: 1 })] });
    const o = baseOpts(agent);
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.unaided, "fail");
      assert.equal(rec.outcome.recovered, "fail");
      assert.equal(rec.outcome.cyclesUsed, 3);
      assert.equal(rec.invocations.length, 4);
      assert.equal(rec.outcome.costUsd, 4);
      assert.equal(rec.outcome.costToPass, null);
      assert.equal(rec.outcome.passed, false);
      assert.equal(rec.outcome.endReason, "failed_after_recovery");
    } finally { o.cleanup(); }
  });

  test("invocation killed at the wall-clock cap: transcript kept, non-pass, no recovery", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ id: "a", value: "42", cost: 1, hang: true })] });
    const o = baseOpts(agent);
    o.wallClockMs = 400;
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.invocations[0].exitReason, "cap_reached");
      assert.equal(rec.invocations[0].capKind, "wallclock");
      assert.equal(rec.invocations[0].costUsd, null);
      assert.equal(rec.outcome.capReached, true);
      assert.equal(rec.outcome.unaided, "fail");
      assert.equal(rec.outcome.recovered, "n/a");
      assert.equal(rec.outcome.passed, false);
      assert.equal(rec.outcome.costToPass, null);
      assert.equal(rec.verifications.length, 0);
      assert.equal(agent.prompts.length, 1);
      const lines = fs.readFileSync(path.join(o.runsRoot, "orm/fixture/task1/rep1/transcript-inv1.jsonl"), "utf-8")
        .trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(lines[0].harness, "invocation_start");
      assert.ok(lines.some((l) => l.event?.type === "assistant"));
      assert.ok(lines.some((l) => l.harness === "cap_reached"));
    } finally { o.cleanup(); }
  });

  test("response cap kills the invocation", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ id: "a", value: "42", cost: 1 })] });
    const o = baseOpts(agent);
    o.maxResponses = 1; // the stub emits 2 responses
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.invocations[0].capKind, "responses");
      assert.equal(rec.outcome.capKind, "responses");
      assert.equal(rec.outcome.passed, false);
    } finally { o.cleanup(); }
  });

  test("re-run keeps the old attempt and gets a new id; no earlier logs reach the workspace", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ id: "a", value: "42", cost: 1 })] });
    const o = baseOpts(agent);
    try {
      const first = await runAttempt(o);
      const second = await runAttempt(o);
      assert.notEqual(first.attemptId, second.attemptId);
      const dir = path.join(o.runsRoot, "orm/fixture/task1/rep1");
      assert.ok(fs.existsSync(path.join(dir, "previous", first.attemptId, "attempt.json")));
      assert.equal(readAttempt(o.runsRoot).attemptId, second.attemptId);
      const names = fs.readdirSync(second.workspace.path);
      assert.ok(!names.some((n) => n.startsWith("benchmark-") || n === "attempt.json" || n.startsWith("transcript")), names.join(","));
      assert.ok(second.workspace.path.startsWith(fs.realpathSync(o.workRoot)));
    } finally { o.cleanup(); }
  });

  test("refuses to run without a model", async () => {
    const o = baseOpts(new StubAgent({ invocations: [inv({ id: "a", cost: 1 })] }));
    try {
      await assert.rejects(runAttempt({ ...o, model: "" }), /--model is required/);
    } finally { o.cleanup(); }
  });
});

describe("workspace", () => {
  test("must be outside the repository", () => {
    assert.throws(() => assertWorkRootOutsideRepo(path.join(repoRoot, "scratch"), repoRoot), /outside the repository/);
    assert.throws(() => assertWorkRootOutsideRepo(repoRoot, repoRoot), /outside the repository/);
    assert.doesNotThrow(() => assertWorkRootOutsideRepo(tmp("ok"), repoRoot));
  });

  test("runAttempt refuses a work root inside the repo", async () => {
    const o = baseOpts(new StubAgent({ invocations: [inv({ id: "a", cost: 1 })] }));
    const inside = path.join(repoRoot, ".never-created-by-test");
    try {
      await assert.rejects(runAttempt({ ...o, workRoot: inside }), /outside the repository/);
    } finally { fs.rmSync(inside, { recursive: true, force: true }); o.cleanup(); }
  });

  test("copy leaves out .env, node_modules, .next, .git and benchmark logs", () => {
    const src = tmp("src");
    const dest = path.join(tmp("dest"), "app");
    fs.writeFileSync(path.join(src, "package.json"), "{}");
    for (const f of [".env", "benchmark-log-run1.json", "benchmark-cycles.json"]) fs.writeFileSync(path.join(src, f), "x");
    for (const d of ["node_modules", ".next", ".git"]) { fs.mkdirSync(path.join(src, d)); fs.writeFileSync(path.join(src, d, "f"), "x"); }
    createWorkspace(src, dest);
    assert.deepEqual(fs.readdirSync(dest), ["package.json"]);
  });

});

describe("measurement", () => {
  const mu = (out: number, cost: number): ModelUsage => ({ inputTokens: 2, outputTokens: out, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: cost });
  const result = (costUsd: number | null, modelUsage: Record<string, ModelUsage> | null, responseModels = ["big"]) =>
    ({ costUsd, reportedCostUsd: costUsd, modelUsage, mainModel: "big", modelsObserved: Object.keys(modelUsage ?? {}), responseModels }) as InvocationResult;

  test("toOwnUsage: a resumed invocation's running total becomes its own cost and tokens", () => {
    // numbers from the owner's check of the real CLI
    const first = result(0.054054, { big: mu(601, 0.054054) });
    assert.equal(toOwnUsage(first, null), first);
    const own = toOwnUsage(result(0.0623216, { big: { ...mu(605, 0.0623216), inputTokens: 4 } }), first);
    assert.ok(Math.abs(own.costUsd! - 0.0082676) < 1e-9);
    assert.equal(own.reportedCostUsd, 0.0623216);
    assert.equal(own.modelUsage!.big.outputTokens, 4);
    assert.equal(own.modelUsage!.big.inputTokens, 2);
  });

  test("toOwnUsage: the main model is this invocation's, not the session's", () => {
    const own = toOwnUsage(result(1.3, { big: mu(100, 1), small: mu(50, 0.3) }, ["small"]), { costUsd: 1, modelUsage: { big: mu(100, 1) } });
    assert.equal(own.mainModel, "small");
    assert.deepEqual(own.modelsObserved, ["small"]);
  });

  test("toOwnUsage: never guesses when totals go down or are missing", () => {
    const before = { costUsd: 1, modelUsage: { big: mu(100, 1) } };
    assert.equal(toOwnUsage(result(0.4, { big: mu(200, 0.4) }), before).costUsd, null);
    assert.equal(toOwnUsage(result(1.4, { big: mu(50, 1.4) }), before).costUsd, null);
    assert.equal(toOwnUsage(result(1.4, { other: mu(50, 0.4) }), before).costUsd, null);
    assert.equal(toOwnUsage(result(1.4, { big: mu(200, 1.4) }), { costUsd: null, modelUsage: null }).costUsd, null);
    assert.equal(toOwnUsage(result(null, null), before).costUsd, null);
  });

  test("sumCosts adds invocation costs and flags a missing one", () => {
    assert.deepEqual(sumCosts([{ costUsd: 1.5 }, { costUsd: 0.25 }]), { total: 1.75, complete: true });
    assert.deepEqual(sumCosts([{ costUsd: 1.5 }, { costUsd: null }]), { total: 1.5, complete: false });
  });

  test("tokens come from modelUsage, not top-level usage (real v1.0 sample)", () => {
    // The sample must really be in the v1.0 data, so this test cannot drift from it.
    const cycles = fs.readFileSync(path.join(repoRoot, "runs/v1.0/orm/typeorm/benchmark-cycles.json"), "utf-8");
    assert.ok(cycles.includes('\\"outputTokens\\":16077') || cycles.includes('"outputTokens":16077'));

    const dir = tmp("ms");
    const s = new StreamSession({
      prompt: "p", cwd: dir, neutralId: "n", sessionId: null, model: "claude-opus-4-6", effort: null, maxResponses: null, wallClockMs: 1000,
      transcriptPath: path.join(dir, "t.jsonl"), stderrPath: path.join(dir, "e.txt"),
    });
    s.onLine(JSON.stringify({ ...assistantEvent({ id: "m1", model: "claude-opus-4-6", tools: [
      { name: "WebSearch" }, { name: "WebFetch", input: { url: "https://example.com/a" } }, { name: "WebFetch", input: { url: "https://example.com/b" } },
    ] }), session_id: "s" }));
    // the same response id repeated (one event per content block) counts once
    s.onLine(JSON.stringify({ ...assistantEvent({ id: "m1", model: "claude-opus-4-6" }), session_id: "s" }));
    s.onLine(JSON.stringify({
      type: "result", subtype: "success", is_error: false, session_id: "s", total_cost_usd: 2.51622625,
      usage: REAL_TOP_LEVEL_USAGE, modelUsage: REAL_MODEL_USAGE, duration_api_ms: 5, num_turns: 15, result: "ok",
    }));
    const r = s.finish({ code: 0, signal: null });
    const u = r.modelUsage!["claude-opus-4-6"];
    assert.equal(u.outputTokens, 16077);
    assert.equal(u.inputTokens, 29);
    assert.equal(u.cacheReadInputTokens, 2780975);
    assert.equal(u.cacheCreationInputTokens, 115787);
    assert.equal(r.mainModel, "claude-opus-4-6");
    assert.equal(r.costUsd, 2.51622625);
    assert.equal(r.modelResponses, 1);
    assert.deepEqual(r.toolCalls, { WebSearch: 1, WebFetch: 2 });
    assert.equal(r.webSearches, 1);
    assert.equal(r.webFetches, 2);
    assert.deepEqual(r.fetchedUrls, ["https://example.com/a", "https://example.com/b"]);
    assert.equal(r.exitReason, "completed");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("parseModelUsage handles missing input", () => {
    assert.equal(parseModelUsage(undefined), null);
    assert.equal(parseModelUsage({}), null);
  });

  test("an invocation with no result event has null cost and is 'killed'", () => {
    const dir = tmp("nr");
    const s = new StreamSession({
      prompt: "p", cwd: dir, neutralId: "n", sessionId: null, model: "m", effort: null, maxResponses: null, wallClockMs: 1,
      transcriptPath: path.join(dir, "t"), stderrPath: path.join(dir, "e"),
    });
    s.onLine("not json");
    const killed = s.finish({ code: null, signal: "SIGKILL" });
    assert.equal(killed.costUsd, null);
    assert.equal(killed.exitReason, "killed");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("installed versions are read from package.json and the lockfile", () => {
    const dir = tmp("pkg");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { drizzle: "^0.3.0" }, devDependencies: { tsx: "^4" } }));
    fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ packages: { "node_modules/drizzle": { version: "0.3.7" } } }));
    const v = readInstalledVersions(dir)!;
    assert.deepEqual(v.dependencies.drizzle, { declared: "^0.3.0", locked: "0.3.7" });
    assert.deepEqual(v.devDependencies.tsx, { declared: "^4", locked: null });
    assert.equal(v.lockfile, "package-lock.json");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("recovery text and agent arguments", () => {
  test("default cleaner strips absolute paths and cuts to a fixed length", () => {
    const out = defaultCleanFailureOutput("Error at /Users/someone/work/app/src/db.ts:12 and C:\\x\\y.ts\nrelative/file.ts stays");
    assert.ok(!out.includes("/Users/someone"));
    assert.ok(out.includes("<path>/db.ts:12"));
    assert.ok(out.includes("relative/file.ts stays"));
    const long = defaultCleanFailureOutput("x".repeat(20000));
    assert.ok(long.length < FAILURE_OUTPUT_MAX_CHARS + 100);
    assert.ok(long.includes("characters cut"));
  });

  test("recovery prompt names the failed step", () => {
    assert.match(recoveryPrompt("build", "boom"), /npm run build[\s\S]*boom/);
  });

  test("real adapter builds the expected command line (not executed)", () => {
    const args = buildClaudeArgs({
      prompt: "hi", cwd: "/w", neutralId: "n", sessionId: "abc", model: "claude-opus-5-5", effort: "high", maxResponses: 50,
      wallClockMs: 1, transcriptPath: "t", stderrPath: "e",
    });
    assert.deepEqual(args, ["--resume", "abc", "-p", "--output-format", "stream-json", "--verbose",
      "--model", "claude-opus-5-5", "--effort", "high", "--dangerously-skip-permissions"]);
  });
});
