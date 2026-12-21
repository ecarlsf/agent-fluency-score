/** Types of the attempt record. Documented field by field in docs/RUN_LOG_FORMAT.md. */
import type { InvocationResult } from "./agent.js";

export const SCHEMA_VERSION = 1;

export type VerifyStepName =
  | "stop_processes" | "db_reset" | "db_setup" | "build" | "start_app" | "tests";

export interface VerifyStep {
  name: VerifyStepName | string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** For the tests step: the phase name. */
  phase?: string;
}

export interface Warmup {
  path: string;
  /** HTTP status, or null if the request failed or hit the fixed limit. */
  status: number | null;
  durationMs: number;
  /** Null for the first start; the phase name for a warm-up after a restart before that phase. */
  afterRestartBefore: string | null;
}

export interface Verification {
  afterInvocation: number; // 1-based index of the invocation it followed
  startedAt: string;
  endedAt: string;
  passed: boolean;
  failedStep: string | null;
  failedPhase: string | null;
  steps: VerifyStep[];
  /** Full output of every step, saved beside attempt.json. */
  logFile: string;
  /** True if the failure is the harness's own (database reset, harness exception), not the agent's work. */
  harnessFault: boolean;
  /** Requests made after each app start, before the tests. Outside every test timeout. */
  warmups: Warmup[];
}

export interface InvocationRecord extends Omit<InvocationResult, "transcriptFile"> {
  index: number; // 1-based
  kind: "initial" | "recovery";
  prompt: string;
  transcriptFile: string; // relative to the attempt directory
  stderrFile: string;
}

export interface DependencyVersion {
  declared: string;
  locked: string | null;
}

export interface AttemptRecord {
  schemaVersion: number;
  status: "running" | "finished";
  attemptId: string;
  category: string;
  tool: string;
  task: number;
  rep: number;

  model: { requested: string; observed: string | null; allObserved: string[] };
  agent: { adapter: string; cliVersion: string | null; effort: string | null };
  limits: { maxResponses: number | null; wallClockMs: number; maxRecoveryCycles: number };
  environment: {
    node: string;
    /** Node.js version where the agent and the app's commands run (the container's, under container isolation). */
    agentNode: string | null;
    postgres: string | null;
    /** `show timezone` of the attempt database. The harness refuses to run unless it is UTC. */
    postgresTimezone: string | null;
    os: string;
    starterAppGitHash: string | null;
    starterAppTreeHash: string | null;
    starterAppDirty: boolean | null;
    harnessGitHash: string | null;
    harnessDirty: boolean | null;
  };
  workspace: { path: string; database: string; neutralId: string };
  isolation: {
    name: string;
    testDefault: boolean;
    preflightOk: boolean | null;
    /** Paths outside the workspace reported by the isolation layer. Recorded, never scored. */
    outsidePaths: string[] | null;
    /** From the isolation layer's finish step: reasons to void (empty = none), its report, where the workspace was saved. */
    checks: { voids: string[]; report: unknown; savedWorkspace: string | null; error?: string } | null;
  };
  /** Recorded after the attempt, never used to score it. */
  toolUse: {
    packages: { name: string; inDependencies: boolean; importedUnderSrc: boolean }[];
  } | null;
  startedAt: string;
  endedAt: string | null;

  invocations: InvocationRecord[];
  verifications: Verification[];

  outcome: {
    unaided: "pass" | "fail" | null;
    recovered: "pass" | "fail" | "n/a" | null;
    cyclesUsed: number;
    passed: boolean | null;
    costUsd: number | null;
    costComplete: boolean | null;
    costToPass: number | null;
    capReached: boolean;
    capKind: string | null;
    capInvocation: number | null;
    endReason: string | null;
    /** True if the harness, not the agent, failed. Such an attempt is a void candidate, not a fail. */
    harnessError: boolean;
  };

  totals: {
    modelResponses: number;
    toolCalls: Record<string, number>;
    webSearches: number;
    webFetches: number;
    fetchedUrls: string[];
    tokensByModel: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>;
    agentWallMs: number;
    attemptWallMs: number;
  };

  harnessError: string | null;

  installedVersions: {
    packageJson: boolean;
    lockfile: string | null;
    dependencies: Record<string, DependencyVersion>;
    devDependencies: Record<string, DependencyVersion>;
  } | null;
}
