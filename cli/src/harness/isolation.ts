/**
 * Interface to the isolation layer (built separately under cli/src/isolation/).
 * The harness calls only these members. The defaults here do no isolation.
 */

export interface Isolation {
  /**
   * Turn raw build/test failure output into the text sent back to the agent.
   * Must be deterministic. The final rule is supplied by the isolation layer.
   */
  cleanFailureOutput(text: string): string;
  /** Extra environment variables for the agent process. */
  agentEnv?(): Record<string, string>;
  /** Wrap the agent command, e.g. to run it as another OS user. */
  wrapAgentSpawn?(command: string, args: string[]): { command: string; args: string[] };
  /** Called once after the workspace and database exist, before the first invocation. */
  prepareAttempt?(ctx: { workspace: string; databaseUrl: string; attemptId: string }): Promise<void> | void;
  /** Called once after the last invocation and verification, before cleanup. */
  finishAttempt?(ctx: { workspace: string; attemptId: string }): Promise<void> | void;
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

export const defaultIsolation: Isolation = {
  cleanFailureOutput: defaultCleanFailureOutput,
};
