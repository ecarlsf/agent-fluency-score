import chalk from "chalk";
import fs from "fs";
import path from "path";
import { getCategory } from "../tasks/index.js";
import { ClaudeAgent } from "./claude-agent.js";
import { StubAgent, type StubScript } from "./stub-agent.js";
import { runAttempt } from "./attempt.js";
import { resolveTaskPrompt } from "./prompt.js";
import type { AgentAdapter } from "./agent.js";
import { hostTestIsolation, type Isolation } from "./isolation.js";
import { createContainerIsolation, defaultAdminUrl } from "./container-isolation.js";

function fail(msg: string): never {
  console.error(chalk.red(`\n  ${msg}\n`));
  process.exit(1);
}

function posInt(name: string, v: string | undefined, required = true): number | null {
  if (v === undefined) return required ? fail(`--${name} is required`) : null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) fail(`--${name} must be a positive integer, got "${v}"`);
  return n;
}

export async function runAttemptCommand(opts: any): Promise<void> {
  if (!opts.model) fail("--model is required. Refusing to run an attempt without a pinned model.");
  const category = getCategory(opts.category);
  if (!category) fail(`Unknown category: ${opts.category}`);
  if (!category.tools.includes(opts.tool)) fail(`Unknown tool "${opts.tool}". Available: ${category.tools.join(", ")}`);
  const taskId = posInt("task", opts.task)!;
  const task = category.tasks.find((t) => t.id === taskId);
  if (!task) fail(`Unknown task ${taskId} for ${opts.category}`);
  const rep = posInt("rep", opts.rep)!;
  const maxResponses = posInt("max-responses", opts.maxResponses, false);
  const wallMin = Number(opts.wallClockMinutes);
  if (!(wallMin > 0)) fail("--wall-clock-minutes must be a positive number");

  const workRoot = opts.workRoot ?? process.env.AFS_WORK_ROOT;
  if (!workRoot) fail("--work-root (or AFS_WORK_ROOT) is required. It must be outside the repository.");
  const testsDir = opts.testsDir ?? process.env.AFS_TESTS_DIR;
  if (!testsDir) fail("--tests-dir (or AFS_TESTS_DIR) is required.");

  const root = path.resolve(opts.root);
  const kind: string = opts.isolation ?? (opts.agent === "claude" ? "container" : "host-test");
  let isolation: Isolation;
  if (kind === "container") {
    isolation = createContainerIsolation({
      adminUrl: defaultAdminUrl(),
      hostDbPort: opts.preflightHostDbPort ? Number(opts.preflightHostDbPort) : undefined,
    });
  } else if (kind === "host-test") {
    // The host implementation does no isolation. A real agent must not run on it.
    if (opts.agent === "claude") fail("--isolation host-test is for the stub agent only. A real agent needs --isolation container.");
    isolation = hostTestIsolation;
  } else fail(`Unknown --isolation "${kind}". Use container or host-test.`);

  let agent: AgentAdapter;
  if (opts.agent === "claude") agent = new ClaudeAgent({ isolation });
  else if (opts.agent === "stub") {
    if (!opts.stubScript) fail("--agent stub needs --stub-script <file>");
    agent = new StubAgent(JSON.parse(fs.readFileSync(opts.stubScript, "utf-8")) as StubScript);
  } else fail(`Unknown --agent "${opts.agent}". Use claude or stub.`);

  const rec = await runAttempt({
    category: opts.category,
    tool: opts.tool,
    taskId,
    rep,
    taskPrompt: resolveTaskPrompt(task, opts.tool),
    model: opts.model,
    effort: opts.effort ?? null,
    maxResponses,
    wallClockMs: Math.round(wallMin * 60_000),
    agent,
    isolation,
    starterDir: path.resolve(opts.starterDir ?? path.join(root, category.starterAppPath ?? "starter-app")),
    repoRoot: root,
    workRoot: path.resolve(workRoot),
    runsRoot: path.resolve(opts.runsRoot ?? path.join(root, "runs", "v2")),
    testsDir: path.resolve(testsDir),
    keepDatabase: opts.keepDatabase,
    removeWorkspace: opts.removeWorkspace,
    log: (m) => console.log(chalk.dim(`  ${m}`)),
  });

  const o = rec.outcome;
  console.log(
    chalk.bold(`\n  ${rec.attemptId}: unaided ${o.unaided}, recovered ${o.recovered}, cycles ${o.cyclesUsed}, ` +
      `cost ${o.costUsd}, costToPass ${o.costToPass}, end: ${o.endReason}\n`)
  );
  if (rec.harnessError) process.exitCode = 2;
}
