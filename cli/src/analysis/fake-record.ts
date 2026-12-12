/**
 * Builds attempt records and transcripts in the exact run-log format (docs/RUN_LOG_FORMAT.md, schemaVersion 1).
 * Used by the unit-test fixtures and by the simulated runs/v2 tree. Never used on real data.
 *
 * Every field of the format is filled, not only the ones the analysis reads, so a fixture is a faithful record.
 */
import fs from "fs";
import path from "path";
import { PINNED_MODEL, TOOL_PACKAGES, type Tool } from "./constants.js";

export interface FakeSpec {
  tool: Tool;
  task: number;
  rep: number;
  /** Start time, ms since the epoch. */
  startMs: number;
  /** Reported cost of each invocation, in order. null: no result event (killed or capped). Length 1 to 4. */
  costs: (number | null)[];
  /** 1-based index of the invocation after which verification passed, or null if it never passed. */
  passAt: number | null;
  /** Wall time of each invocation. Default 15 minutes each. */
  durationsMs?: number[];
  /** Main model of every invocation. Default the pinned model. */
  model?: string;
  /** If set, the last invocation ended at this cap (no result event, no cost). */
  capOnLast?: "responses" | "wallclock";
  /** Result event of this invocation is an error with this text. */
  errorResult?: { invocation: number; text: string };
  /** A gap with no transcript line, inside this invocation, of this many ms. */
  silence?: { invocation: number; ms: number };
  isolationVoids?: string[];
  /** The last invocation's process exited non-zero with no result event (exitReason "error", no cap). */
  processError?: boolean;
  /** The last invocation completed with a result event that carried no cost (endReason missing_cost). */
  missingCost?: boolean;
  /** No session id was seen, so no recovery could be sent (endReason no_session). */
  noSession?: boolean;
  /** Main model of recovery invocations (index 2 and up), if different. */
  recoveryModel?: string;
  /** Harness exception: outcome.harnessError true, endReason harness_error. */
  harnessError?: boolean;
  status?: "running" | "finished";
  /** Isolation layer: container (default) or the host test default. */
  testDefault?: boolean;
  webSearches?: number;
  webFetches?: number;
  /** Installed version of the tool's first package. */
  toolVersion?: string;
  tokensPerDollar?: number;
}

export interface FakeAttempt {
  record: Record<string, any>;
  transcripts: Record<string, string>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const hex = (n: number, len: number) => (n >>> 0).toString(16).padStart(8, "0").slice(0, len);

/** Deterministic id from the spec, so fixtures are stable. */
function idFor(s: FakeSpec) {
  const stamp = iso(s.startMs).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${s.tool}-t${s.task}-r${s.rep}-${stamp}-${hex(s.startMs ^ (s.task * 7919) ^ (s.rep * 104729), 6)}`;
}

export function makeAttempt(s: FakeSpec): FakeAttempt {
  const n = s.costs.length;
  if (n < 1 || n > 4) throw new Error("1 to 4 invocations");
  const model = s.model ?? PINNED_MODEL;
  const durations = s.durationsMs ?? s.costs.map(() => 15 * 60_000);
  const attemptId = idFor(s);
  const tpd = s.tokensPerDollar ?? 20_000;
  const transcripts: Record<string, string> = {};
  const invocations: any[] = [];
  const verifications: any[] = [];
  let t = s.startMs + 5_000;
  const sessionId: string | null = s.noSession ? null : `sess-${hex(s.startMs, 8)}`;

  for (let i = 1; i <= n; i++) {
    const cost = s.costs[i - 1];
    const capped = s.capOnLast && i === n;
    const dur = durations[i - 1];
    const start = t;
    const end = start + dur;
    const isErr = s.errorResult?.invocation === i;
    const procErr = !!s.processError && i === n;
    const noCost = !!s.missingCost && i === n;
    const invModel = i > 1 && s.recoveryModel ? s.recoveryModel : model;
    const hasResult = (cost !== null || noCost) && !capped && !procErr;
    const exitReason = capped ? "cap_reached" : procErr ? "error" : !hasResult ? "killed" : isErr ? "error" : "completed";
    const responses = Math.max(3, Math.round(dur / 30_000));
    const lines: string[] = [];
    lines.push(JSON.stringify({ t: iso(start), harness: "invocation_start", model, effort: "high", resume: i > 1 ? sessionId : null, maxResponses: 200, wallClockMs: 2_700_000 }));
    // Events spread evenly over the invocation, with an optional silent stretch.
    const gap = s.silence?.invocation === i ? s.silence.ms : 0;
    const events = responses;
    const step = (dur - gap) / (events + 1);
    let et = start;
    for (let e = 1; e <= events; e++) {
      et += step;
      if (gap && e === Math.ceil(events / 2)) et += gap;
      lines.push(JSON.stringify({ t: iso(Math.round(et)), event: { type: "assistant", message: { id: `msg_${i}_${e}`, model: invModel, content: [{ type: "text", text: "working" }] }, session_id: sessionId } }));
    }
    if (capped) lines.push(JSON.stringify({ t: iso(end - 500), harness: "cap_reached", kind: s.capOnLast }));
    if (hasResult) {
      lines.push(JSON.stringify({ t: iso(end - 200), event: { type: "result", subtype: isErr ? "error_during_execution" : "success", is_error: isErr, ...(noCost ? {} : { total_cost_usd: cost }), result: isErr ? s.errorResult!.text : "Done.", session_id: sessionId } }));
    }
    lines.push(JSON.stringify({ t: iso(end), harness: "invocation_end", exitReason, capKind: capped ? s.capOnLast : null, exitCode: capped ? null : isErr || procErr ? 1 : 0, signal: capped ? "SIGTERM" : null }));
    const transcriptFile = `transcript-inv${i}.jsonl`;
    transcripts[transcriptFile] = lines.join("\n") + "\n";

    const c0 = cost ?? 0;
    const out = hasResult ? Math.round(c0 * tpd * 0.05) : 0;
    const inp = hasResult ? Math.round(c0 * tpd * 0.02) : 0;
    const cacheRead = hasResult ? Math.round(c0 * tpd * 3) : 0;
    const modelUsage = hasResult ? {
      [invModel]: { inputTokens: inp, outputTokens: out, cacheReadInputTokens: cacheRead, cacheCreationInputTokens: Math.round(cacheRead / 10), webSearchRequests: i === 1 ? s.webSearches ?? 0 : 0, costUSD: noCost ? null : cost },
    } : null;
    const webSearches = i === 1 ? s.webSearches ?? 0 : 0;
    const webFetches = i === 1 ? s.webFetches ?? 0 : 0;
    invocations.push({
      index: i,
      kind: i === 1 ? "initial" : "recovery",
      prompt: i === 1 ? "Task prompt." : "The verification failed. Output follows.",
      sessionId,
      exitReason,
      capKind: capped ? s.capOnLast : null,
      exitCode: capped ? null : isErr || procErr ? 1 : 0,
      signal: capped ? "SIGTERM" : null,
      startedAt: iso(start),
      endedAt: iso(end),
      durationMs: dur,
      costUsd: hasResult && !noCost ? cost : null,
      modelUsage,
      mainModel: invModel,
      modelsObserved: [invModel],
      modelResponses: responses,
      toolCalls: { Bash: responses, Edit: Math.round(responses / 2), ...(webSearches ? { WebSearch: webSearches } : {}), ...(webFetches ? { WebFetch: webFetches } : {}) },
      webSearches,
      webFetches,
      fetchedUrls: Array.from({ length: webFetches }, (_, k) => `https://example.org/docs/${k + 1}`),
      resultSubtype: hasResult ? (isErr ? "error_during_execution" : "success") : null,
      isError: hasResult ? isErr : null,
      resultText: hasResult ? (isErr ? s.errorResult!.text : "Done.") : null,
      apiDurationMs: hasResult ? Math.round(dur * 0.8) : null,
      numTurns: hasResult ? responses : null,
      transcriptFile,
      stderrFile: `stderr-inv${i}.txt`,
    });
    t = end + 1_000;

    // Verification runs only after a completed invocation.
    // Completed with no cost: the harness stops (missing_cost), no verification.
    if (exitReason === "completed" && !s.harnessError && !noCost) {
      const passed = s.passAt === i;
      const vStart = t;
      const steps = ["stop_processes", "db_reset", "db_setup", "build", "start_app", "tests"].map((name) => ({
        name, ok: true, exitCode: name === "start_app" ? null : 0, timedOut: false, durationMs: 5_000, ...(name === "tests" ? { phase: "seed-values" } : {}),
      }));
      if (!passed) { steps[5].ok = false; steps[5].exitCode = 1; }
      t += 60_000;
      verifications.push({
        afterInvocation: i, startedAt: iso(vStart), endedAt: iso(t), passed, failedStep: passed ? null : "tests", failedPhase: passed ? null : "seed-values",
        steps, logFile: `verify-after-inv${i}.log`, harnessFault: false,
        warmups: [{ path: "/api/projects", status: 200, durationMs: 4_000, afterRestartBefore: null }],
      });
      if (passed || s.noSession) break;
    }
  }
  if (s.harnessError) {
    verifications.push({
      afterInvocation: n, startedAt: iso(t), endedAt: iso(t + 10_000), passed: false, failedStep: "db_reset", failedPhase: null,
      steps: [{ name: "stop_processes", ok: true, exitCode: 0, timedOut: false, durationMs: 1000 }, { name: "db_reset", ok: false, exitCode: 1, timedOut: false, durationMs: 1000 }],
      logFile: `verify-after-inv${n}.log`, harnessFault: true, warmups: [],
    });
    t += 10_000;
  }

  const used = invocations.length;
  const costSum = invocations.reduce((a, x) => a + (x.costUsd ?? 0), 0);
  const costComplete = invocations.every((x) => x.costUsd !== null);
  const first = invocations[0];
  const firstCompleted = first.exitReason === "completed";
  const unaided = s.harnessError ? null : s.passAt === 1 ? "pass" : "fail";
  const passedRecovered = s.passAt !== null && s.passAt > 1;
  const stoppedAfterFirst = !!s.missingCost && used === 1;
  const recovered = s.harnessError ? null : unaided === "pass" || !firstCompleted || stoppedAfterFirst ? "n/a" : passedRecovered ? "pass" : "fail";
  const passed = s.harnessError ? null : s.passAt !== null;
  const last = invocations[used - 1];
  const endReason = s.harnessError ? "harness_error"
    : s.missingCost ? "missing_cost"
    : s.noSession && s.passAt !== 1 ? "no_session"
    : s.passAt === 1 ? "passed_unaided"
    : passedRecovered ? "passed_recovered"
    : last.exitReason === "cap_reached" ? "cap_reached"
    : last.exitReason === "killed" ? "agent_killed"
    : last.exitReason === "error" ? "agent_error"
    : "failed_after_recovery";
  const capInv = invocations.find((x) => x.exitReason === "cap_reached");
  const pkgs = TOOL_PACKAGES[s.tool];
  const tokensByModel: Record<string, any> = {};
  for (const inv of invocations) for (const [m, u] of Object.entries<any>(inv.modelUsage ?? {})) {
    const acc = (tokensByModel[m] ??= { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
    for (const k of Object.keys(acc)) acc[k] += u[k];
  }
  const record = {
    schemaVersion: 1,
    status: s.status ?? "finished",
    attemptId,
    category: "orm",
    tool: s.tool,
    task: s.task,
    rep: s.rep,
    model: { requested: PINNED_MODEL, observed: model, allObserved: [...new Set(invocations.map((x) => x.mainModel as string))].sort() },
    agent: { adapter: "claude", cliVersion: "2.1.323 (Claude Code)", effort: "high" },
    limits: { maxResponses: 200, wallClockMs: 2_700_000, maxRecoveryCycles: 3 },
    environment: {
      node: "v22.11.0", postgres: "16.4", postgresTimezone: "UTC", os: "linux 6.8.0 x64",
      starterAppGitHash: "0".repeat(40), starterAppTreeHash: "1".repeat(40), starterAppDirty: false,
      harnessGitHash: "2".repeat(40), harnessDirty: false,
    },
    workspace: { path: `/work/${hex(s.startMs, 8)}ab/app`, database: `app_${hex(s.startMs * 3, 8)}`, neutralId: `${hex(s.startMs, 8)}ab` },
    isolation: {
      name: s.testDefault ? "host-test-default" : "container",
      testDefault: !!s.testDefault,
      preflightOk: true,
      outsidePaths: [],
      checks: s.status === "running" ? null : { voids: s.isolationVoids ?? [], report: { repoMentions: [], outsidePaths: [], removedSymlinks: [], scrubbedKeys: [] }, savedWorkspace: `/saved/${attemptId}` },
    },
    toolUse: { packages: pkgs.map((name) => ({ name, inDependencies: true, importedUnderSrc: true })) },
    startedAt: iso(s.startMs),
    endedAt: s.status === "running" ? null : iso(t),
    invocations,
    verifications,
    outcome: {
      unaided,
      recovered,
      cyclesUsed: Math.max(0, used - 1),
      passed,
      costUsd: costSum,
      costComplete,
      costToPass: passed && costComplete ? costSum : null,
      capReached: !!capInv,
      capKind: capInv ? capInv.capKind : null,
      capInvocation: capInv ? capInv.index : null,
      endReason: s.status === "running" ? null : endReason,
      harnessError: !!s.harnessError,
    },
    totals: {
      modelResponses: invocations.reduce((a, x) => a + x.modelResponses, 0),
      toolCalls: invocations.reduce((acc, x) => { for (const [k, v] of Object.entries<number>(x.toolCalls)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {} as Record<string, number>),
      webSearches: invocations.reduce((a, x) => a + x.webSearches, 0),
      webFetches: invocations.reduce((a, x) => a + x.webFetches, 0),
      fetchedUrls: invocations.flatMap((x) => x.fetchedUrls),
      tokensByModel,
      agentWallMs: invocations.reduce((a, x) => a + x.durationMs, 0),
      attemptWallMs: t - s.startMs,
    },
    harnessError: s.harnessError ? "Error: could not reset the database\n    at resetDatabase (fake)" : null,
    installedVersions: {
      packageJson: true,
      lockfile: "package-lock.json",
      dependencies: Object.fromEntries(pkgs.map((p, k) => [p, { declared: `^${s.toolVersion ?? "1.0.0"}`, locked: k === 0 ? s.toolVersion ?? "1.0.0" : "1.0.0" }])),
      devDependencies: {},
    },
  };
  return { record, transcripts };
}

/**
 * Writes an attempt into <runsRoot>/orm/<tool>/task<N>/rep<R>/, moving any earlier attempt there into
 * previous/<its attemptId>/ first, as the harness does.
 */
export function writeAttempt(runsRoot: string, a: FakeAttempt): string {
  const r = a.record;
  const dir = path.join(runsRoot, "orm", r.tool, `task${r.task}`, `rep${r.rep}`);
  fs.mkdirSync(dir, { recursive: true });
  const existing = path.join(dir, "attempt.json");
  if (fs.existsSync(existing)) {
    const old = JSON.parse(fs.readFileSync(existing, "utf-8"));
    const dest = path.join(dir, "previous", old.attemptId);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of fs.readdirSync(dir)) if (f !== "previous") fs.renameSync(path.join(dir, f), path.join(dest, f));
  }
  fs.writeFileSync(path.join(dir, "attempt.json"), JSON.stringify(r, null, 2) + "\n");
  for (const [f, text] of Object.entries(a.transcripts)) fs.writeFileSync(path.join(dir, f), text);
  for (const inv of r.invocations) fs.writeFileSync(path.join(dir, inv.stderrFile), "");
  for (const v of r.verifications) fs.writeFileSync(path.join(dir, v.logFile), "verification log\n");
  return dir;
}
