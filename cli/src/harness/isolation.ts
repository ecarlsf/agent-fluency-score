/**
 * Interface to the isolation layer (built separately under cli/src/isolation/).
 * The harness calls only these members. The defaults here do no isolation.
 */

import { databaseTimezone, databaseUrl, dropDb, postgresVersion, resetDb, setDbTimezoneUtc } from "./db.js";

export interface DatabaseHandle {
  databaseName: string;
  /** Connection string written to the workspace .env and given to every verification command. */
  databaseUrl: string;
  /** `show timezone` as seen by a connection to this database. The harness refuses anything but UTC. */
  timezone: string | null;
}

export interface VerifyCommandContext {
  workspace: string;
  neutralId: string;
  databaseUrl: string;
  /** Port the harness expects the dev server on (kind "dev" only). */
  port?: number;
}

/**
 * What the harness needs from an isolation layer. A real implementation must
 * provide the database, the agent wrapper and the verification wrapper so the
 * agent and the app run where the study says they run. Only the neutral id
 * (random, no tool/task/rep) may appear in anything the agent can see.
 */
export interface CleanContext {
  /** "build" for db_setup and build failures, "test" for everything else. */
  kind?: "test" | "build";
  /** Host path of the workspace, so the cleaner can name it as a known root. */
  workspace?: string;
  /** End of the app's server log, raw. Set when a test phase failed. */
  serverLog?: string;
}

/** What finishAttempt reports. Recorded in attempt.json. */
export interface FinishReport {
  /** Paths outside the workspace the agent used, from the isolation checks. Recorded, never scored. */
  outsidePaths?: string[];
  /** Reasons the isolation checks say to void the attempt. Empty means none. */
  voids?: string[];
  /** Free-text report for the run log (repo mentions, config changes, scrubbed keys). */
  report?: unknown;
  /** Where the workspace was moved to, if the layer moved it. */
  savedWorkspace?: string;
}

export interface Isolation {
  readonly name: string;
  /** True for the host implementation below. The `attempt` command refuses it for a real agent. */
  readonly isTestDefault: boolean;
  /**
   * Turn raw build/test failure output into the text sent back to the agent.
   * Must be deterministic. The final rule is supplied by the isolation layer.
   */
  cleanFailureOutput(text: string, opts?: CleanContext): string;
  /** Check what can be checked before the first attempt. Problems abort the attempt. */
  preflight?(): Promise<{ ok: boolean; problems: string[] }>;
  databaseServerVersion(): Promise<string | null>;
  /** Node.js version where the agent and the app run, when that is not the harness's own. */
  agentNodeVersion?(): Promise<string | null>;
  /** Where this attempt's workspace goes. Default `<workRoot>/<neutralId>/app`. */
  workspacePath?(workRoot: string, neutralId: string): string;
  /** Create the attempt database and return its connection details. */
  createDatabase(ctx: { neutralId: string }): Promise<DatabaseHandle>;
  /** Verification step 2: an empty database again, same connection string. */
  resetDatabase(ctx: { neutralId: string }): Promise<void>;
  dropDatabase(ctx: { neutralId: string }): Promise<void>;
  /** Stop everything the agent left running (verification step 1, and after a cap kill). */
  stopAgentProcesses?(ctx: { workspace: string; neutralId: string }): Promise<void> | void;
  /** Stop the running app (before a restart and at the end of verification). */
  stopApp?(ctx: { workspace: string; neutralId: string }): Promise<void> | void;
  /** Extra environment variables for the agent process. */
  agentEnv?(): Record<string, string>;
  /** Wrap the agent command, e.g. to run it inside a container or as another OS user. */
  wrapAgentSpawn?(command: string, args: string[], ctx: { workspace: string; neutralId: string }): { command: string; args: string[] };
  /** Wrap a verification command (db_setup, build, dev) so it runs inside the app container. */
  wrapVerifyCommand?(kind: "db_setup" | "build" | "dev", command: string, args: string[], ctx: VerifyCommandContext): { command: string; args: string[]; env?: Record<string, string> };
  /** URL the test commands use to reach the app. Default http://127.0.0.1:<port>. */
  appBaseUrl?(port: number): string;
  /** Called once after the workspace and database exist, before the first invocation. */
  prepareAttempt?(ctx: { workspace: string; databaseUrl: string; neutralId: string }): Promise<void> | void;
  /** Paths outside the workspace the agent touched, as seen by the isolation layer. Recorded, never scored. */
  reportOutsidePaths?(ctx: { workspace: string; neutralId: string }): Promise<string[]> | string[];
  /**
   * Called once after the last invocation and verification. Receives the
   * transcript files of every invocation (as the harness wrote them).
   */
  finishAttempt?(ctx: { workspace: string; neutralId: string; transcriptFiles: string[]; attemptDir: string }): Promise<FinishReport | void> | FinishReport | void;
}

export const FAILURE_OUTPUT_MAX_CHARS = 4000;

/**
 * Default rule: replace absolute paths with `<path>` (keeping the last path
 * segment), then cut to FAILURE_OUTPUT_MAX_CHARS, keeping the head and tail.
 */
export function defaultCleanFailureOutput(text: string): string {
  const noPaths = text.replace(
    /(?<![\w.])(?:[A-Za-z]:\\|\/)(?:[^\s:'"`()<>\[\]{}|,;]+[\/\\])+([^\s:'"`()<>\[\]{}|,;\/\\]*)/g,
    (_m, last: string) => (last ? `<path>/${last}` : "<path>/")
  );
  if (noPaths.length <= FAILURE_OUTPUT_MAX_CHARS) return noPaths;
  const head = Math.floor((FAILURE_OUTPUT_MAX_CHARS * 2) / 3);
  const tail = FAILURE_OUTPUT_MAX_CHARS - head;
  const cut = noPaths.length - FAILURE_OUTPUT_MAX_CHARS;
  return `${noPaths.slice(0, head)}\n... [${cut} characters cut] ...\n${noPaths.slice(-tail)}`;
}

/**
 * Host implementation: no isolation at all. It exists so the harness can be
 * tested with the stub agent. Do not use it with a real agent.
 */
export const hostTestIsolation: Isolation = {
  name: "host-test-default",
  isTestDefault: true,
  cleanFailureOutput(text, opts) {
    let out = defaultCleanFailureOutput(text);
    if (opts?.serverLog) out += `\n\nEnd of the app's server log:\n${defaultCleanFailureOutput(opts.serverLog)}`;
    return out;
  },
  async databaseServerVersion() { return postgresVersion(); },
  async createDatabase({ neutralId }) {
    const databaseName = `db_${neutralId}`;
    resetDb(databaseName);
    setDbTimezoneUtc(databaseName);
    return { databaseName, databaseUrl: databaseUrl(databaseName), timezone: databaseTimezone(databaseName) };
  },
  async resetDatabase({ neutralId }) {
    resetDb(`db_${neutralId}`);
    setDbTimezoneUtc(`db_${neutralId}`);
  },
  async dropDatabase({ neutralId }) { dropDb(`db_${neutralId}`); },
};
