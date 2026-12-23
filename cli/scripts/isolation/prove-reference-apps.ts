/**
 * Runs a finished app through the real attempt path, for each tool and task, with a stub in place of the agent:
 * container, database, setup, build, app, tests and finish step. No real agent runs. It shows that a correct
 * solution passes in the container for every tool, so a failure in the study is the attempt's and not the harness's.
 *
 *   npx tsx scripts/isolation/prove-reference-apps.ts --reference-dir <dir with one app per tool> \
 *     --tests-dir <dir> --work-root <outside the repo> --runs-root <scratch dir> [--tools a,b] [--tasks 1,2]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { InvocationRequest } from "../../src/harness/agent.js";
import { runAttempt } from "../../src/harness/attempt.js";
import { createContainerIsolation, defaultAdminUrl } from "../../src/harness/container-isolation.js";
import { StubAgent, assistantEvent, resultEvent } from "../../src/harness/stub-agent.js";
import { containerName } from "../../src/isolation/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { values: v } = parseArgs({
  options: {
    "reference-dir": { type: "string" }, "tests-dir": { type: "string" }, "work-root": { type: "string" }, "runs-root": { type: "string" },
    tools: { type: "string", default: "prisma,drizzle,kysely,typeorm" }, tasks: { type: "string", default: "1,2,3,4,5" },
  },
});
const dir = (name: "reference-dir" | "tests-dir" | "work-root" | "runs-root") => {
  if (!v[name]) { console.error(`--${name} is required`); process.exit(2); }
  return path.resolve(v[name]!);
};
const [referenceDir, testsDir, workRoot, runsRoot] = [dir("reference-dir"), dir("tests-dir"), dir("work-root"), dir("runs-root")];

/** Not part of a solution, or made by the attempt itself. */
const SKIP = new Set(["node_modules", ".next", ".env"]);

class ReferenceAgent extends StubAgent {
  constructor(private app: string) {
    super({ invocations: [{ events: [assistantEvent({ id: "m1" }), resultEvent({ costUsd: 1 })] }] });
  }
  async invoke(req: InvocationRequest) {
    for (const name of fs.readdirSync(this.app)) {
      if (!SKIP.has(name)) fs.cpSync(path.join(this.app, name), path.join(req.cwd, name), { recursive: true });
    }
    // Installed inside the container, as an agent would, so packages with native parts get their Linux build.
    const r = spawnSync("docker", ["exec", containerName(req.neutralId, "agent"), "npm", "ci", "--no-audit", "--no-fund"], { encoding: "utf-8", timeout: 600_000 });
    if (r.status !== 0) throw new Error(`npm ci failed in the container:\n${(r.stdout + r.stderr).slice(-2000)}`);
    return super.invoke(req);
  }
}

let failed = 0;
for (const tool of v.tools!.split(",")) {
  for (const task of v.tasks!.split(",").map(Number)) {
    const rec = await runAttempt({
      category: "orm", tool, taskId: task, rep: 1, taskPrompt: "Reference app.", model: "stub-model",
      agent: new ReferenceAgent(path.join(referenceDir, tool)), isolation: createContainerIsolation({ adminUrl: defaultAdminUrl() }),
      starterDir: path.join(repoRoot, "orm-starter-app"), repoRoot, workRoot, runsRoot, testsDir, wallClockMs: 60_000,
    });
    const voids = rec.isolation.checks?.voids ?? ["finish step did not run"];
    const ok = rec.outcome.unaided === "pass" && !rec.harnessError && voids.length === 0;
    if (!ok) failed++;
    const steps = rec.verifications[0]?.steps.map((s) => `${s.name} ${(s.durationMs / 1000).toFixed(0)}s`).join(", ") ?? "";
    console.log(`RESULT ${ok ? "pass" : "FAIL"} | ${tool} | task ${task} | ${rec.verifications[0]?.failedStep ?? "-"} | voids: ${voids.join("; ") || "none"} | ${steps}${rec.harnessError ? `\n${rec.harnessError}` : ""}`);
  }
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
