/**
 * End to end with the stub agent, through a real container per attempt and the
 * dedicated database server (cli/scripts/isolation/start-db.sh). No real agent runs.
 * Skipped only when Docker or the dedicated server cannot be reached.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "child_process";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import pg from "pg";
import { fileURLToPath } from "url";
import { runAttempt, type AttemptOptions } from "../src/harness/attempt.js";
import { createContainerIsolation, defaultAdminUrl, dockerReachable } from "../src/harness/container-isolation.js";
import { StubAgent, assistantEvent, resultEvent, type StubInvocation } from "../src/harness/stub-agent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const starterDir = path.join(here, "fixtures/starter");
const testsDir = path.join(here, "fixtures/tests");

let adminUrl = "";
let skip: string | false = false;
try {
  if (!dockerReachable()) skip = "Docker is not reachable";
  else {
    adminUrl = defaultAdminUrl();
    const imgs = spawnSync("docker", ["image", "inspect", "afs-iso-agent:2.1.323"], { stdio: "ignore" });
    if (imgs.status !== 0) skip = "image afs-iso-agent:2.1.323 is missing (see docs/ISOLATION.md section 7)";
  }
} catch (e: any) { skip = `dedicated database server settings not found: ${e.message}`; }

const tmp = (l: string) => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `afs-${l}-`));

/** A TCP port nothing listens on, standing in for "the host PostgreSQL is not reachable". */
function unusedPort(): Promise<number> {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
}

function inv(value: string, id: string): StubInvocation {
  return {
    files: { "value.txt": value },
    events: [assistantEvent({ id, tools: [{ name: "Write" }] }), resultEvent({ costUsd: 1, sessionId: "s" })].map((e: any) => ({ ...e, session_id: "s" })),
  };
}

async function dbExists(name: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { return (await c.query("select 1 from pg_database where datname=$1", [name])).rowCount === 1; } finally { await c.end(); }
}

function containers(): string[] {
  return spawnSync("docker", ["ps", "-a", "--filter", "label=afs.iso=1", "--format", "{{.Names}}"], { encoding: "utf-8" }).stdout.split("\n").filter((n) => /^[ca][0-9a-f]{12}$/.test(n));
}

describe("end to end through a container and the dedicated database server", { skip }, () => {
  test("stub agent passes unaided; the app ran in a container against the dedicated server", async () => {
    const workRoot = tmp("e2e-w"), runsRoot = tmp("e2e-r");
    const before = containers();
    const opts: AttemptOptions = {
      category: "orm", tool: "typeorm", taskId: 1, rep: 1, taskPrompt: "Do it.", model: "stub-model",
      agent: new StubAgent({ invocations: [inv("42", "m1")] }), starterDir, repoRoot, workRoot, runsRoot, testsDir,
      isolation: createContainerIsolation({ adminUrl, hostDbPort: await unusedPort() }),
      toolPackages: ["typeorm"], wallClockMs: 30_000,
      verifyTimeouts: { dbSetupMs: 120_000, buildMs: 120_000, appStartMs: 60_000, defaultPhaseMs: 60_000 },
    };
    try {
      const rec = await runAttempt(opts);
      assert.equal(rec.harnessError, null, rec.harnessError ?? "");
      assert.equal(rec.outcome.unaided, "pass");
      assert.equal(rec.outcome.costToPass, 1);
      assert.equal(rec.isolation.name, "container-per-attempt");
      assert.equal(rec.isolation.testDefault, false);
      assert.equal(rec.isolation.preflightOk, true);
      assert.match(rec.workspace.database, /^app_[0-9a-f]{8}$/);
      assert.match(rec.environment.postgresTimezone ?? "", /^(UTC|Etc\/UTC)$/);
      assert.match(rec.environment.postgres ?? "", /^14\.15/);
      // verification steps all ran, including the restart
      assert.deepEqual(rec.verifications[0].steps.map((s) => s.name), ["stop_processes", "db_reset", "db_setup", "build", "start_app", "tests", "tests", "restart_app", "tests"]);
      assert.ok(rec.verifications[0].warmups.every((w) => w.status === 200));
      // finish step: workspace moved to saved/, no voids, transcripts and config saved
      const saved = rec.isolation.checks!.savedWorkspace!;
      assert.ok(saved && fs.existsSync(path.join(saved, "value.txt")));
      assert.ok(!fs.existsSync(rec.workspace.path), "workspace moved out of attempts/");
      assert.match(fs.readFileSync(path.join(saved, ".env"), "utf-8"), /@db:5432\/app_[0-9a-f]{8}/);
      assert.deepEqual(rec.isolation.checks!.voids, []);
      assert.ok(fs.existsSync(path.join(path.dirname(saved), "transcripts", "inv1.jsonl")));
      assert.ok(rec.toolUse && rec.toolUse.packages[0].name === "typeorm");
      // nothing left behind: no containers, database dropped
      assert.deepEqual(containers().filter((n) => !before.includes(n)), []);
      assert.equal(await dbExists(rec.workspace.database), false);
    } finally { fs.rmSync(workRoot, { recursive: true, force: true }); fs.rmSync(runsRoot, { recursive: true, force: true }); }
  });

  test("fails, then recovers in a container; the recovery text uses the real cleaner", async () => {
    const workRoot = tmp("e2e-w"), runsRoot = tmp("e2e-r");
    const agent = new StubAgent({ invocations: [inv("41", "a"), inv("42", "b")] });
    try {
      const rec = await runAttempt({
        category: "orm", tool: "typeorm", taskId: 1, rep: 1, taskPrompt: "Do it.", model: "stub-model", agent,
        starterDir, repoRoot, workRoot, runsRoot, testsDir, wallClockMs: 30_000,
        isolation: createContainerIsolation({ adminUrl, hostDbPort: await unusedPort() }),
        verifyTimeouts: { dbSetupMs: 120_000, buildMs: 120_000, appStartMs: 60_000, defaultPhaseMs: 60_000 },
      });
      assert.equal(rec.harnessError, null, rec.harnessError ?? "");
      assert.equal(rec.outcome.unaided, "fail");
      assert.equal(rec.outcome.recovered, "pass");
      assert.equal(rec.outcome.cyclesUsed, 1);
      const p = agent.prompts[1];
      assert.ok(p.includes("expected 42"));
      assert.ok(!p.includes(rec.workspace.path) && !p.includes(workRoot), "no host path in the recovery text");
      assert.ok(p.includes("--- app server log (last part) ---"), "server log appended by the real cleaner");
    } finally { fs.rmSync(workRoot, { recursive: true, force: true }); fs.rmSync(runsRoot, { recursive: true, force: true }); }
  });

  test("pre-flight fails the attempt as harness_error when the host PostgreSQL is reachable from a container", async () => {
    // A listener on the host that answers like PostgreSQL, in its own process.
    const srv = spawn("node", [path.join(here, "fixtures/fake-pg.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<number>((res) => srv.stdout!.once("data", (d) => res(Number(String(d).trim()))));
    const workRoot = tmp("e2e-w"), runsRoot = tmp("e2e-r");
    const agent = new StubAgent({ invocations: [inv("42", "m1")] });
    try {
      const rec = await runAttempt({
        category: "orm", tool: "typeorm", taskId: 1, rep: 1, taskPrompt: "x", model: "stub-model", agent,
        starterDir, repoRoot, workRoot, runsRoot, testsDir, wallClockMs: 30_000,
        isolation: createContainerIsolation({ adminUrl, hostDbPort: port }),
      });
      assert.equal(rec.outcome.harnessError, true);
      assert.equal(rec.outcome.endReason, "harness_error");
      assert.equal(rec.isolation.preflightOk, false);
      assert.match(rec.harnessError ?? "", /host PostgreSQL answers at/);
      assert.equal(agent.prompts.length, 0);
      assert.equal(rec.workspace.database, "");
    } finally { srv.kill(); fs.rmSync(workRoot, { recursive: true, force: true }); fs.rmSync(runsRoot, { recursive: true, force: true }); }
  });
});
