/**
 * One attempt = one (tool, task, repetition): fresh workspace outside the repo,
 * fresh database, fresh agent session. Nothing carries over between attempts.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import os from "os";
import type { AgentAdapter, InvocationResult, SessionTotals } from "./agent.js";
import { sumCosts, toOwnUsage } from "./agent.js";
import { hostTestIsolation, type Isolation } from "./isolation.js";
import { checkToolUse, TOOL_PACKAGES } from "./toolcheck.js";
import { SCHEMA_VERSION, type AttemptRecord, type InvocationRecord } from "./record.js";
import { stopProcessesInside, tryExec } from "./shell.js";
import { readInstalledVersions } from "./tools.js";
import { verify } from "./verify.js";

export const DEFAULT_WALL_CLOCK_MS = 45 * 60 * 1000;
export const MAX_RECOVERY_CYCLES = 3;

export interface AttemptOptions {
  category: string;
  tool: string;
  taskId: number;
  rep: number;
  /** Task prompt with the tool name already filled in. */
  taskPrompt: string;
  model: string;
  effort?: string | null;
  maxResponses?: number | null;
  wallClockMs?: number;
  agent: AgentAdapter;
  isolation?: Isolation;
  starterDir: string;
  /** Root of this repository; the workspace must not be inside it. */
  repoRoot: string;
  /** Directory that holds all workspaces. Must be outside repoRoot. */
  workRoot: string;
  /** e.g. <repo>/runs/v2 ; attempt files go in <runsRoot>/<category>/<tool>/task<n>/rep<n>/ */
  runsRoot: string;
  testsDir: string;
  /** Packages that count as "the tool" for the recorded (never scored) tool-use check. */
  toolPackages?: string[];
  keepDatabase?: boolean;
  removeWorkspace?: boolean;
  verifyTimeouts?: { dbSetupMs?: number; buildMs?: number; appStartMs?: number; defaultPhaseMs?: number };
  log?: (msg: string) => void;
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realpathLoose(p: string): string {
  // realpath of the nearest existing ancestor + the remainder
  let cur = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(cur)) { rest.unshift(path.basename(cur)); cur = path.dirname(cur); }
  return path.join(fs.realpathSync(cur), ...rest);
}

export function assertWorkRootOutsideRepo(workRoot: string, repoRoot: string): void {
  if (isInside(realpathLoose(workRoot), realpathLoose(repoRoot))) {
    throw new Error(`Work root must be outside the repository: ${workRoot} is inside ${repoRoot}`);
  }
}

/** Random id for anything the agent can see (workspace folder, database name). No tool, task or repetition in it. */
export function newNeutralId(): string {
  return crypto.randomBytes(5).toString("hex");
}

export function isUtc(tz: string | null): boolean {
  return tz !== null && /^(utc|etc\/utc|etc\/uct|uct|etc\/zulu|zulu|etc\/gmt|gmt)$/i.test(tz.trim());
}

export function newAttemptId(tool: string, task: number, rep: number, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${tool}-t${task}-r${rep}-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
}

const STARTER_COPY_EXCLUDE = new Set([".git", "node_modules", ".next", ".env"]);

export function createWorkspace(starterDir: string, workspace: string): void {
  fs.mkdirSync(workspace, { recursive: true });
  fs.cpSync(starterDir, workspace, {
    recursive: true,
    filter: (src) => {
      const name = path.basename(src);
      return !STARTER_COPY_EXCLUDE.has(name) && !name.startsWith("benchmark-");
    },
  });
}

function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/** Move a previous attempt's files into previous/<its attempt id>/. */
function archivePrevious(attemptDir: string): void {
  const file = path.join(attemptDir, "attempt.json");
  if (!fs.existsSync(file)) return;
  let oldId = "unknown-" + Date.now();
  try { oldId = JSON.parse(fs.readFileSync(file, "utf-8")).attemptId ?? oldId; } catch { /* keep fallback */ }
  const dest = path.join(attemptDir, "previous", oldId);
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(attemptDir)) {
    if (f === "previous") continue;
    fs.renameSync(path.join(attemptDir, f), path.join(dest, f));
  }
}

function gitInfo(repoRoot: string, starterRel: string) {
  const head = tryExec("git", ["rev-parse", "HEAD"], repoRoot);
  const harnessDirty = head ? (tryExec("git", ["status", "--porcelain", "--", "cli/src"], repoRoot) ?? "") !== "" : null;
  const starterHash = tryExec("git", ["log", "-1", "--format=%H", "--", starterRel], repoRoot) || null;
  const starterTree = tryExec("git", ["rev-parse", `HEAD:${starterRel}`], repoRoot);
  const starterDirty = head ? (tryExec("git", ["status", "--porcelain", "--", starterRel], repoRoot) ?? "") !== "" : null;
  return { head, harnessDirty, starterHash, starterTree, starterDirty };
}

const STEP_LABEL: Record<string, string> = {
  db_reset: "database reset",
  db_setup: "npm run db:setup",
  build: "npm run build",
  start_app: "starting the app in development mode",
  tests: "the task's tests",
  verify_error: "the check harness",
};

export function recoveryPrompt(failedStep: string, cleanedOutput: string): string {
  return `A check run after your last response failed at this step: ${STEP_LABEL[failedStep] ?? failedStep}.\n\nOutput:\n\n${cleanedOutput}\n`;
}

export async function runAttempt(o: AttemptOptions): Promise<AttemptRecord> {
  if (!o.model) throw new Error("--model is required: refusing to run an attempt without a pinned model");
  const log = o.log ?? (() => {});
  const isolation = o.isolation ?? hostTestIsolation;
  const wallClockMs = o.wallClockMs ?? DEFAULT_WALL_CLOCK_MS;

  fs.mkdirSync(o.workRoot, { recursive: true });
  assertWorkRootOutsideRepo(o.workRoot, o.repoRoot);
  const preflightOk: boolean | null = null;

  const attemptDir = path.join(o.runsRoot, o.category, o.tool, `task${o.taskId}`, `rep${o.rep}`);
  fs.mkdirSync(attemptDir, { recursive: true });
  archivePrevious(attemptDir);

  const attemptId = newAttemptId(o.tool, o.taskId, o.rep);
  const neutralId = newNeutralId();
  let dbName = "";
  let dbUrl = "";
  const realWorkRoot = fs.realpathSync(o.workRoot);
  const workspace = isolation.workspacePath?.(realWorkRoot, neutralId) ?? path.join(realWorkRoot, neutralId, "app");
  const starterRel = path.relative(o.repoRoot, o.starterDir);
  const git = gitInfo(o.repoRoot, starterRel);
  const startedAt = new Date();

  const rec: AttemptRecord = {
    schemaVersion: SCHEMA_VERSION,
    status: "running",
    attemptId,
    category: o.category,
    tool: o.tool,
    task: o.taskId,
    rep: o.rep,
    model: { requested: o.model, observed: null, allObserved: [] },
    agent: { adapter: o.agent.name, cliVersion: null, effort: o.effort ?? null },
    limits: { maxResponses: o.maxResponses ?? null, wallClockMs, maxRecoveryCycles: MAX_RECOVERY_CYCLES },
    environment: {
      node: process.version,
      agentNode: null,
      postgres: null,
      postgresTimezone: null,
      os: `${os.platform()} ${os.release()} ${os.arch()}`,
      starterAppGitHash: git.starterHash,
      starterAppTreeHash: git.starterTree,
      starterAppDirty: git.starterDirty,
      harnessGitHash: git.head,
      harnessDirty: git.harnessDirty,
    },
    workspace: { path: workspace, database: "", neutralId },
    isolation: { name: isolation.name, testDefault: isolation.isTestDefault, preflightOk, outsidePaths: null, checks: null },
    toolUse: null,
    startedAt: startedAt.toISOString(),
    endedAt: null,
    invocations: [],
    verifications: [],
    outcome: {
      unaided: null, recovered: null, cyclesUsed: 0, passed: null, costUsd: null, costComplete: null,
      costToPass: null, capReached: false, capKind: null, capInvocation: null, endReason: null, harnessError: false,
    },
    totals: {
      modelResponses: 0, toolCalls: {}, webSearches: 0, webFetches: 0, fetchedUrls: [],
      tokensByModel: {}, agentWallMs: 0, attemptWallMs: 0,
    },
    harnessError: null,
    installedVersions: null,
  };
  const save = () => writeJsonAtomic(path.join(attemptDir, "attempt.json"), rec);
  // Written before the pre-flight check, so that an attempt killed from here on leaves a "running" record.
  save();
  const results: InvocationResult[] = [];
  let sessionTotals: SessionTotals | null = null;

  const recompute = () => {
    const { total, complete } = sumCosts(results);
    const t = rec.totals;
    t.modelResponses = results.reduce((a, r) => a + r.modelResponses, 0);
    t.toolCalls = {};
    t.tokensByModel = {};
    t.fetchedUrls = results.flatMap((r) => r.fetchedUrls);
    t.webSearches = results.reduce((a, r) => a + r.webSearches, 0);
    t.webFetches = results.reduce((a, r) => a + r.webFetches, 0);
    t.agentWallMs = results.reduce((a, r) => a + r.durationMs, 0);
    for (const r of results) {
      for (const [k, v] of Object.entries(r.toolCalls)) t.toolCalls[k] = (t.toolCalls[k] ?? 0) + v;
      for (const [m, u] of Object.entries(r.modelUsage ?? {})) {
        const x = (t.tokensByModel[m] ??= { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
        x.inputTokens += u.inputTokens; x.outputTokens += u.outputTokens;
        x.cacheReadInputTokens += u.cacheReadInputTokens; x.cacheCreationInputTokens += u.cacheCreationInputTokens;
      }
    }
    rec.outcome.costUsd = results.length ? total : null;
    rec.outcome.costComplete = results.length ? complete : null;
    // main model of the attempt: the model with the highest total cost over invocations
    const byModel: Record<string, number> = {};
    for (const r of results) for (const [m, u] of Object.entries(r.modelUsage ?? {})) byModel[m] = (byModel[m] ?? 0) + (u.costUSD ?? 0);
    const main = Object.entries(byModel).sort((a, b) => b[1] - a[1])[0]?.[0] ?? results.find((r) => r.mainModel)?.mainModel ?? null;
    rec.model.observed = main;
    // The version the agent reported from where it ran wins over the host's CLI,
    // which is a different install when the agent runs in a container.
    const seen = [...new Set(results.map((r) => r.cliVersionObserved).filter((v): v is string => !!v))];
    if (seen.length) rec.agent.cliVersion = seen.join(", ");
    rec.model.allObserved = [...new Set(results.flatMap((r) => r.modelsObserved))].sort();
  };

  let invocationIndex = 0;
  const invoke = async (prompt: string, kind: "initial" | "recovery", sessionId: string | null): Promise<InvocationResult> => {
    invocationIndex++;
    const n = invocationIndex;
    const transcriptFile = `transcript-inv${n}.jsonl`;
    const stderrFile = `stderr-inv${n}.txt`;
    log(`invocation ${n} (${kind}) ...`);
    const reported = await o.agent.invoke({
      prompt, cwd: workspace, neutralId, sessionId, model: o.model, effort: o.effort ?? null,
      maxResponses: o.maxResponses ?? null, wallClockMs,
      transcriptPath: path.join(attemptDir, transcriptFile),
      stderrPath: path.join(attemptDir, stderrFile),
    });
    const res = toOwnUsage(reported, sessionId ? sessionTotals : null);
    sessionTotals = { costUsd: reported.costUsd, modelUsage: reported.modelUsage };
    results.push(res);
    const { transcriptFile: _abs, ...rest } = res;
    const irec: InvocationRecord = { index: n, kind, prompt, ...rest, transcriptFile, stderrFile };
    rec.invocations.push(irec);
    if (res.capKind && !rec.outcome.capReached) {
      rec.outcome.capReached = true;
      rec.outcome.capKind = res.capKind;
      rec.outcome.capInvocation = n;
    }
    recompute();
    save();
    log(`invocation ${n}: ${res.exitReason}, cost ${res.costUsd}`);
    return res;
  };

  /** Returns a reason string if the attempt cannot continue after this invocation. */
  const stopReason = (res: InvocationResult): string | null => {
    if (res.exitReason === "cap_reached") return "cap_reached";
    if (res.exitReason === "killed") return "agent_killed";
    if (res.exitReason === "error") return "agent_error";
    if (res.costUsd === null) return "missing_cost";
    if (!res.sessionId) return "no_session";
    return null;
  };

  const doVerify = async () => {
    const out = await verify({
      workspace, neutralId, isolation, databaseUrl: dbUrl, testsDir: o.testsDir, taskId: o.taskId,
      logFile: path.join(attemptDir, `verify-after-inv${invocationIndex}.log`),
      afterInvocation: invocationIndex, timeouts: o.verifyTimeouts,
    });
    rec.verifications.push(out.verification);
    save();
    log(`verification after invocation ${invocationIndex}: ${out.verification.passed ? "pass" : "FAIL at " + out.verification.failedStep}`);
    return out;
  };

  try {
    if (isolation.preflight) {
      const pf = await isolation.preflight();
      rec.isolation.preflightOk = pf.ok;
      save();
      if (!pf.ok) throw new Error(`Isolation pre-flight failed:\n- ${pf.problems.join("\n- ")}`);
    }
    rec.agent.cliVersion = await o.agent.version().catch(() => null);
    rec.environment.postgres = await isolation.databaseServerVersion();
    rec.environment.agentNode = isolation.agentNodeVersion ? await isolation.agentNodeVersion().catch(() => null) : process.version;
    const handle = await isolation.createDatabase({ neutralId });
    dbName = handle.databaseName;
    dbUrl = handle.databaseUrl;
    rec.workspace.database = dbName;
    rec.environment.postgresTimezone = handle.timezone;
    save();
    if (!isUtc(handle.timezone)) {
      throw new Error(`Refusing to run: the database timezone is "${handle.timezone}", not UTC.`);
    }
    createWorkspace(o.starterDir, workspace);
    fs.writeFileSync(path.join(workspace, ".env"), `DATABASE_URL=${dbUrl}\n`);
    await isolation.prepareAttempt?.({ workspace, databaseUrl: dbUrl, neutralId });
    save();

    const finishWith = (reason: string) => { rec.outcome.endReason = reason; };

    const first = await invoke(o.taskPrompt, "initial", null);
    const stop1 = stopReason(first);
    if (stop1) {
      rec.outcome.unaided = "fail";
      rec.outcome.recovered = "n/a";
      finishWith(stop1);
    } else {
      let v = await doVerify();
      if (v.verification.harnessFault) {
        finishWith("harness_error");
        rec.outcome.harnessError = true;
        rec.harnessError = `verification failed in the harness at step ${v.verification.failedStep}: ${v.failureOutput.slice(0, 2000)}`;
      } else if (v.verification.passed) {
        rec.outcome.unaided = "pass";
        rec.outcome.recovered = "n/a";
        finishWith("passed_unaided");
      } else {
        rec.outcome.unaided = "fail";
        rec.outcome.recovered = "fail";
        let sessionId = first.sessionId;
        for (let cycle = 1; cycle <= MAX_RECOVERY_CYCLES; cycle++) {
          const failed = v.verification.failedStep!;
          const cleaned = isolation.cleanFailureOutput(v.failureOutput, {
            kind: failed === "build" || failed === "db_setup" ? "build" : "test",
            workspace,
            serverLog: v.serverLogTail || undefined,
          });
          const res = await invoke(recoveryPrompt(v.verification.failedStep!, cleaned), "recovery", sessionId);
          rec.outcome.cyclesUsed = cycle;
          const stop = stopReason(res);
          if (stop) { finishWith(stop); break; }
          sessionId = res.sessionId ?? sessionId;
          v = await doVerify();
          if (v.verification.harnessFault) {
            finishWith("harness_error");
            rec.outcome.harnessError = true;
            rec.harnessError = `verification failed in the harness at step ${v.verification.failedStep}: ${v.failureOutput.slice(0, 2000)}`;
            break;
          }
          if (v.verification.passed) {
            rec.outcome.recovered = "pass";
            finishWith("passed_recovered");
            break;
          }
          if (cycle === MAX_RECOVERY_CYCLES) finishWith("failed_after_recovery");
        }
      }
    }

    if (rec.outcome.harnessError) {
      // Not the agent's fault: no pass/fail verdict, so the attempt can be voided.
      rec.outcome.passed = null;
      rec.outcome.costToPass = null;
    } else {
      rec.outcome.passed = rec.outcome.unaided === "pass" || rec.outcome.recovered === "pass";
      rec.outcome.costToPass = rec.outcome.passed && rec.outcome.costComplete ? rec.outcome.costUsd : null;
    }
  } catch (e: any) {
    rec.harnessError = String(e?.stack ?? e);
    rec.outcome.endReason = "harness_error";
    rec.outcome.harnessError = true;
    rec.outcome.passed = null;
    rec.outcome.costToPass = null;
  } finally {
    try { await stopProcessesInside(workspace); } catch { /* best effort */ }
    try { rec.installedVersions = readInstalledVersions(workspace); } catch { /* workspace missing */ }
    try { rec.toolUse = checkToolUse(workspace, o.toolPackages ?? TOOL_PACKAGES[o.tool] ?? []); } catch { /* workspace missing */ }
    try { rec.isolation.outsidePaths = (await isolation.reportOutsidePaths?.({ workspace, neutralId })) ?? null; } catch { /* best effort */ }
    try {
      const fin = rec.isolation.preflightOk === false || !dbName ? undefined : await isolation.finishAttempt?.({
        workspace, neutralId, attemptDir,
        transcriptFiles: rec.invocations.map((i) => path.join(attemptDir, i.transcriptFile)),
      });
      if (fin) {
        if (fin.outsidePaths) rec.isolation.outsidePaths = fin.outsidePaths;
        rec.isolation.checks = { voids: fin.voids ?? [], report: fin.report ?? null, savedWorkspace: fin.savedWorkspace ?? null };
      }
    } catch (e: any) {
      rec.isolation.checks = { voids: [], report: null, savedWorkspace: null, error: String(e?.message ?? e) };
      rec.outcome.harnessError = true;
      rec.outcome.passed = null;
      rec.outcome.costToPass = null;
      rec.harnessError = (rec.harnessError ?? "") + `\nisolation finish failed: ${e?.stack ?? e}`;
      rec.outcome.endReason = "harness_error";
    }
    if (!o.keepDatabase && dbName) { try { await isolation.dropDatabase({ neutralId }); } catch { /* best effort */ } }
    if (o.removeWorkspace && !rec.isolation.checks?.savedWorkspace) { fs.rmSync(path.dirname(workspace), { recursive: true, force: true }); }
    rec.endedAt = new Date().toISOString();
    rec.totals.attemptWallMs = Date.now() - startedAt.getTime();
    rec.status = "finished";
    save();
  }
  return rec;
}
