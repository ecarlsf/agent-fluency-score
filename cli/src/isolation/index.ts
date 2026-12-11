/**
 * Isolation for attempts: the interface the harness calls.
 * Design: docs/DESIGN.md section 7. Decisions and evidence: docs/ISOLATION.md.
 * Nothing here imports from the harness files.
 *
 * Per attempt, in order:
 *   1. attemptPaths(studyRoot, id); copy the starter app into paths.workspace.
 *   2. createAttemptDatabase(adminUrl, id); write connectionString(db, { host: DB_HOST_IN_NETWORK, port: 5432 })
 *      into the workspace's environment file.
 *   3. docker agentContainerArgs(...); docker listConfigArgs(...) must print nothing (clean configuration).
 *   4. For each invocation: docker agentExecArgs(...) with --output-format stream-json --verbose; save stdout
 *      to saved/<id>/transcripts/. Parse with parseTranscript.
 *   5. Verification: stop the agent's processes, resetAttemptDatabase, then appContainerArgs(...) for
 *      db:setup, build and dev; run the tests on the host against 127.0.0.1:<hostPort>.
 *      Send failures back through cleanFailureOutput(text, { kind, knownRoots: { [workspace]: "." } }).
 *   6. After the last invocation: docker copyConfigOutArgs(...) to saved/<id>/config; remove the container;
 *      moveWorkspaceToSaved(paths); snapshotDirectory(savedConfig); runIsolationChecks(...) with
 *      configBefore = {} (the image's folder is empty) and paths { workspaceRoot: CONTAINER_WORKSPACE,
 *      homeDir: CONTAINER_HOME }. Any reason voids the attempt.
 *   7. dropAttemptDatabase(adminUrl, db).
 */
export {
  cleanFailureOutput, truncateHeadWeighted, replaceAbsolutePaths,
  PATH_TOKEN, DEFAULT_MAX_LENGTH, DEFAULT_HEAD_SHARE,
  type CleanFailureOptions,
} from "./clean-failure-output.js";

export {
  parseTranscript, fileToolPaths, bashCommands,
  type ParsedTranscript, type ToolCall, type PathUse,
} from "./transcript.js";

export {
  runIsolationChecks, checkRepoAddress, checkPathsOutsideWorkspace, findPathsOutsideWorkspace,
  checkConfigDirChanges, checkClaudeJsonKeys, diffSnapshots, globToRegExp,
  REPO_ADDRESS_PATTERNS, DEFAULT_PATH_ALLOWLIST, PACKAGE_CACHE_ALLOWLIST, SYSTEM_ALLOWLIST,
  CONTAINER_SCRATCH_ALLOWLIST, CONFIG_ALLOWLIST, CONFIG_DENYLIST, CLAUDE_JSON_GUARDED_KEYS,
  type VoidCheckInput, type PathCheckOptions, type PathViolation, type DirSnapshot, type ConfigChange,
} from "./void-checks.js";

export {
  createAttemptDatabase, resetAttemptDatabase, dropAttemptDatabase, ensureAgentGroupRole,
  connectionString, attemptDbName, NAME_PREFIX, AGENT_GROUP_ROLE,
  type AttemptDatabase, type ConnectionTarget,
} from "./database.js";

export {
  attemptPaths, assertOutsideRepo, containerName, agentContainerArgs, agentExecArgs,
  copyConfigOutArgs, listConfigArgs, appContainerArgs, findCredentials,
  AGENT_IMAGE, ATTEMPT_NETWORK, DB_HOST_IN_NETWORK, CONTAINER_WORKSPACE, CONTAINER_HOME,
  CONTAINER_CONFIG_DIR, CREDENTIAL_PATTERNS,
  type AttemptPaths, type AgentExecOptions,
} from "./container.js";

export { snapshotDirectory, moveWorkspaceToSaved } from "./snapshot.js";
