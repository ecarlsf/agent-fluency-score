import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { runAttempt, isUtc, type AttemptOptions } from "../src/harness/attempt.js";
import { ClaudeAgent } from "../src/harness/claude-agent.js";
import type { InvocationRequest } from "../src/harness/agent.js";
import { StubAgent, assistantEvent, resultEvent, type StubInvocation } from "../src/harness/stub-agent.js";
import { hostTestIsolation, type Isolation } from "../src/harness/isolation.js";
import { postgresReachable } from "../src/harness/db.js";
import { checkToolUse } from "../src/harness/toolcheck.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const starterDir = path.join(here, "fixtures/starter");
const testsDir = path.join(here, "fixtures/tests");
const fakeAgent = path.join(here, "fixtures/fake-agent.mjs");
const needsPg = postgresReachable() ? {} : { skip: "PostgreSQL is not reachable" };

const tmp = (l: string) => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `afs-${l}-`));

function inv(opts: { value?: string; files?: Record<string, string> }): StubInvocation {
  return {
    files: { ...(opts.value !== undefined ? { "value.txt": opts.value } : {}), ...opts.files },
    events: [assistantEvent({ id: "a", tools: [{ name: "Write" }] }), resultEvent({ costUsd: 1, sessionId: "s" })]
      .map((e: any) => ({ ...e, session_id: "s" })),
  };
}

function base(agent: StubAgent, extra: Partial<AttemptOptions> = {}): AttemptOptions & { cleanup: () => void } {
  const workRoot = tmp("w"), runsRoot = tmp("r");
  return {
    category: "orm", tool: "typeorm", taskId: 3, rep: 2, taskPrompt: "Do it.", model: "stub-model", agent,
    starterDir, repoRoot, workRoot, runsRoot, testsDir, wallClockMs: 20_000,
    verifyTimeouts: { appStartMs: 15_000, defaultPhaseMs: 15_000 },
    ...extra,
    cleanup: () => { fs.rmSync(workRoot, { recursive: true, force: true }); fs.rmSync(runsRoot, { recursive: true, force: true }); },
  };
}
const readRec = (runsRoot: string) => JSON.parse(fs.readFileSync(path.join(runsRoot, "orm/typeorm/task3/rep2/attempt.json"), "utf-8"));

describe("neutral names", () => {
  test("workspace path, database name and .env do not carry the tool, task or repetition", needsPg, async () => {
    const o = base(new StubAgent({ invocations: [inv({ value: "42" })] }), { keepDatabase: true });
    try {
      const rec = await runAttempt(o);
      assert.match(rec.workspace.neutralId, /^[0-9a-f]{10}$/);
      assert.match(rec.workspace.database, /^db_[0-9a-f]{10}$/);
      const env = fs.readFileSync(path.join(rec.workspace.path, ".env"), "utf-8");
      for (const s of [rec.workspace.path.replace(fs.realpathSync(o.workRoot), ""), rec.workspace.database, env]) {
        assert.ok(!/typeorm|t3-r2|task|rep2|20\d{6}T/i.test(s), s);
        assert.ok(!s.includes(rec.attemptId));
      }
      assert.ok(rec.attemptId.startsWith("typeorm-t3-r2-")); // descriptive id stays harness-side
      await hostTestIsolation.dropDatabase({ neutralId: rec.workspace.neutralId });
    } finally { o.cleanup(); }
  });
});

describe("time zone", () => {
  test("isUtc", () => {
    assert.ok(isUtc("UTC") && isUtc("Etc/UTC"));
    assert.ok(!isUtc("America/Los_Angeles") && !isUtc(null));
  });

  test("agent, db:setup, build and dev run with TZ=UTC; database timezone is recorded", needsPg, async () => {
    // db:setup and build fail unless TZ=UTC; the test phase checks the app's TZ.
    const o = base(new StubAgent({ invocations: [inv({ value: "42" })] }), { tool: "fixture", taskId: 1, rep: 1 });
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.unaided, "pass");
      assert.match(rec.environment.postgresTimezone ?? "", /^(UTC|Etc\/UTC)$/i);
    } finally { o.cleanup(); }
  });

  test("refuses to run when the database timezone is not UTC; the agent is never invoked", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ value: "42" })] });
    const iso: Isolation = { ...hostTestIsolation, createDatabase: async (c) => ({ ...(await hostTestIsolation.createDatabase(c)), timezone: "America/Los_Angeles" }) };
    const o = base(agent, { tool: "fixture", taskId: 1, rep: 1, isolation: iso });
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.endReason, "harness_error");
      assert.match(rec.harnessError ?? "", /not UTC/);
      assert.equal(agent.prompts.length, 0);
    } finally { o.cleanup(); }
  });
});

describe("real adapter with a fake agent executable", () => {
  function req(over: Partial<InvocationRequest> = {}): InvocationRequest {
    const dir = tmp("fa");
    return { prompt: "go", cwd: dir, neutralId: "n1", sessionId: null, model: "fake-model", effort: "low", maxResponses: null,
      wallClockMs: 30_000, transcriptPath: path.join(dir, "t.jsonl"), stderrPath: path.join(dir, "e.txt"), ...over };
  }
  const agent = (mode: string, sleep: string, extraEnv: Record<string, string> = {}) =>
    new ClaudeAgent({ command: fakeAgent, afterResultGraceMs: 2500, isolation: { ...hostTestIsolation, agentEnv: () => ({ FAKE_MODE: mode, FAKE_SLEEP: sleep, ...extraEnv }) } });
  const sleeping = (n: string) => spawnSync("pgrep", ["-f", `sleep ${n}`]).stdout.toString().trim();

  test("a background process holding stdout open does not delay a finished invocation", async () => {
    const r = req();
    const t0 = Date.now();
    const res = await agent("bg-holds-stdout", "23").invoke(r);
    assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
    assert.equal(res.exitReason, "completed");
    assert.equal(res.capKind, null);
    assert.equal(res.costUsd, 0.75);
    assert.equal(res.modelUsage!["fake-model"].outputTokens, 2);
    assert.equal(sleeping("23"), "", "the leftover process in the agent's group was killed");
    const lines = fs.readFileSync(r.transcriptPath, "utf-8").trim().split("\n");
    assert.ok(JSON.parse(lines[lines.length - 1]).harness === "invocation_end");
  });

  test("passes TZ=UTC and the expected arguments to the agent", async () => {
    const argsFile = path.join(tmp("args"), "a.json");
    const res = await agent("plain", "1", { FAKE_ARGS_FILE: argsFile }).invoke(req({ sessionId: "abc" }));
    assert.match(res.resultText ?? "", /TZ=UTC/);
    const args = JSON.parse(fs.readFileSync(argsFile, "utf-8"));
    assert.deepEqual(args.slice(0, 2), ["--resume", "abc"]);
    assert.ok(args.includes("stream-json") && args.includes("--verbose") && args.includes("fake-model"));
  });

  test("the prompt goes in on stdin and never appears on the command line", async () => {
    const dir = tmp("stdin"), argsFile = path.join(dir, "a.json"), stdinFile = path.join(dir, "in.txt");
    const prompt = "Fix the app.\nIt is started with `npm run dev`. \u00e9\n";
    const res = await agent("plain", "1", { FAKE_ARGS_FILE: argsFile, FAKE_STDIN_FILE: stdinFile }).invoke(req({ prompt, sessionId: "abc" }));
    assert.equal(res.exitReason, "completed");
    assert.equal(fs.readFileSync(stdinFile, "utf-8"), prompt);
    assert.ok(!JSON.parse(fs.readFileSync(argsFile, "utf-8")).some((a: string) => a.includes("npm run dev")));
  });

  test("no result: the wall-clock cap kills the whole process group", async () => {
    const res = await agent("hang-no-result", "24").invoke(req({ wallClockMs: 700 }));
    assert.equal(res.exitReason, "cap_reached");
    assert.equal(res.capKind, "wallclock");
    assert.equal(res.costUsd, null);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(sleeping("24"), "");
  });

  test("a result that arrived before the cap decides the outcome", async () => {
    // The agent prints its result and then never exits; the cap fires after the result.
    const res = await agent("result-then-hang", "1").invoke(req({ wallClockMs: 800 }));
    assert.equal(res.exitReason, "completed");
    assert.equal(res.capKind, null);
    assert.equal(res.costUsd, 0.75);
  });

  test("response cap kills the agent", async () => {
    const res = await agent("many-responses", "1").invoke(req({ maxResponses: 3 }));
    assert.equal(res.exitReason, "cap_reached");
    assert.equal(res.capKind, "responses");
  });
});

describe("recovery text, warm-up and harness errors", () => {
  test("warm-up is recorded; recovery message carries the cleaned app server log", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ value: "41" }), inv({ value: "42" })] });
    const o = base(agent, { tool: "fixture", taskId: 1, rep: 1 });
    try {
      const rec = await runAttempt(o);
      assert.deepEqual(rec.verifications[0].warmups.map((x: any) => [x.path, x.status]), [["/value", 200], ["/state", 200]]);
      const w = rec.verifications[1].warmups;
      assert.deepEqual(w.map((x: any) => [x.path, x.status, x.afterRestartBefore]),
        [["/value", 200, null], ["/state", 200, null], ["/value", 200, "read-after-restart"], ["/state", 200, "read-after-restart"]]);
      assert.ok(w.every((x: any) => typeof x.durationMs === "number"));
      assert.equal(rec.outcome.recovered, "pass");
      const p = agent.prompts[1];
      assert.ok(p.includes("End of the app's server log"));
      assert.ok(p.includes("served value 41"));
      assert.ok(!p.includes(rec.workspace.path), "absolute workspace path was cleaned out of the log");
    } finally { o.cleanup(); }
  });

  test("a harness failure is recorded as harness_error, not as a fail", needsPg, async () => {
    const agent = new StubAgent({ invocations: [inv({ value: "42" })] });
    const iso: Isolation = { ...hostTestIsolation, resetDatabase: async () => { throw new Error("cannot reset"); } };
    const o = base(agent, { tool: "fixture", taskId: 1, rep: 1, isolation: iso });
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.harnessError, true);
      assert.equal(rec.outcome.endReason, "harness_error");
      assert.equal(rec.outcome.passed, null);
      assert.equal(rec.outcome.unaided, null);
      assert.equal(rec.outcome.costToPass, null);
      assert.equal(rec.verifications[0].harnessFault, true);
      assert.equal(agent.prompts.length, 1, "no recovery cycle for a harness fault");
    } finally { o.cleanup(); }
  });

  test("a missing manifest is a harness error too", needsPg, async () => {
    const o = base(new StubAgent({ invocations: [inv({ value: "42" })] }), { tool: "fixture", taskId: 9, rep: 1 });
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.harnessError, true);
    } finally { o.cleanup(); }
  });
});

describe("recorded, never scored", () => {
  test("tool package in dependencies and imported under src/", () => {
    const dir = tmp("tu");
    fs.mkdirSync(path.join(dir, "src/lib"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { kysely: "^1", pg: "^8" } }));
    fs.writeFileSync(path.join(dir, "src/lib/db.ts"), `import { Kysely } from "kysely";\nconst x = require("pg/lib/x");`);
    assert.deepEqual(checkToolUse(dir, ["kysely", "typeorm", "pg"]).packages, [
      { name: "kysely", inDependencies: true, importedUnderSrc: true },
      { name: "typeorm", inDependencies: false, importedUnderSrc: false },
      { name: "pg", inDependencies: true, importedUnderSrc: true },
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("attempt record carries the tool-use check and the isolation layer's outside paths", needsPg, async () => {
    const files = { "package.json": JSON.stringify({ name: "x", scripts: JSON.parse(fs.readFileSync(path.join(starterDir, "package.json"), "utf-8")).scripts, dependencies: { kysely: "^1" } }), "src/db.ts": `import { Kysely } from "kysely";` };
    const iso: Isolation = { ...hostTestIsolation, reportOutsidePaths: () => ["/etc/hosts"] };
    const o = base(new StubAgent({ invocations: [inv({ value: "42", files })] }), { tool: "kysely", taskId: 1, rep: 1, isolation: iso });
    try {
      await runAttempt(o);
      const rec = JSON.parse(fs.readFileSync(path.join(o.runsRoot, "orm/kysely/task1/rep1/attempt.json"), "utf-8"));
      assert.deepEqual(rec.toolUse.packages, [{ name: "kysely", inDependencies: true, importedUnderSrc: true }]);
      assert.deepEqual(rec.isolation.outsidePaths, ["/etc/hosts"]);
      assert.equal(rec.outcome.passed, true); // recorded, not scored
    } finally { o.cleanup(); }
  });
});

describe("isolation interface", () => {
  test("verification commands and the agent command go through the isolation wrappers", needsPg, async () => {
    const kinds: string[] = [];
    const iso: Isolation = {
      ...hostTestIsolation,
      isTestDefault: false,
      name: "recording",
      wrapVerifyCommand: (kind, c, a) => { kinds.push(kind); return { command: c, args: a }; },
      preflight: async () => ({ ok: true, problems: [] }),
    };
    const o = base(new StubAgent({ invocations: [inv({ value: "42" })] }), { tool: "fixture", taskId: 1, rep: 1, isolation: iso });
    try {
      const rec = await runAttempt(o);
      assert.deepEqual(kinds, ["db_setup", "build", "dev", "dev"]); // dev twice: start and restart
      assert.equal(rec.isolation.name, "recording");
      assert.equal(rec.isolation.preflightOk, true);
    } finally { o.cleanup(); }
  });

  test("a failed pre-flight is recorded as harness_error; nothing is created and the agent never runs", async () => {
    const agent = new StubAgent({ invocations: [inv({ value: "42" })] });
    const o = base(agent, { isolation: { ...hostTestIsolation, preflight: async () => ({ ok: false, problems: ["no container runtime"] }) } });
    try {
      const rec = await runAttempt(o);
      assert.equal(rec.outcome.harnessError, true);
      assert.equal(rec.outcome.endReason, "harness_error");
      assert.equal(rec.isolation.preflightOk, false);
      assert.match(rec.harnessError ?? "", /pre-flight failed[\s\S]*no container runtime/);
      assert.equal(agent.prompts.length, 0);
      assert.equal(rec.workspace.database, "");
      assert.ok(!fs.existsSync(path.dirname(rec.workspace.path)));
    } finally { o.cleanup(); }
  });

  test("the attempt command refuses the host implementation for a real agent", () => {
    const r = spawnSync("npx", ["tsx", "src/index.ts", "attempt", "-c", "orm", "-t", "drizzle", "--task", "1", "--rep", "1",
      "--model", "m", "--work-root", tmp("cw"), "--tests-dir", testsDir, "--agent", "claude", "--isolation", "host-test"], { cwd: path.join(repoRoot, "cli"), encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /host-test is for the stub agent only/);
  });
});
