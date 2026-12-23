/**
 * Isolation for attempts: the interface the harness calls.
 * Design: docs/DESIGN.md section 7. Decisions and evidence: docs/ISOLATION.md.
 * Nothing here imports from the harness files. Every `Command` is run by the
 * harness as `spawn(cmd.command, cmd.args)`.
 *
 * Per study session:
 *   0. cli/scripts/isolation/start-db.sh, then preflight({ adminUrl }) must return [].
 *
 * Per attempt, in order:
 *   1. paths = attemptPaths(studyRoot, id); assertOutsideRepo(studyRoot, repoRoot);
 *      copy the starter app into paths.workspace.
 *   2. { db, connectionString } = await provisionAttemptDatabase(adminUrl); write
 *      connectionString into the workspace's environment file; keep id -> db.database.
 *   3. run startAgentContainer({ attemptId: id, workspaceHostPath: paths.workspace });
 *      run listConfigCommand(id): it must print nothing (clean configuration).
 *   4. each invocation: run wrapAgentCommand({ attemptId: id, agentArgs }) with
 *      agentArgs including `-p ... --output-format stream-json --verbose`; save stdout
 *      under paths.savedTranscripts. parseTranscript(stdout).
 *   5. verification: run stopAgentProcesses(id); await resetAttemptDatabase(adminUrl, db);
 *      run verificationCommand({ step: "setup" }), then "build", then "dev" (detached,
 *      hostPort); run the tests on the host against http://127.0.0.1:<hostPort>;
 *      on failure, send cleanFailureOutput(testOutput, { kind: "test",
 *      knownRoots: { [paths.workspace]: "/workspace" }, serverLog: <tail of `docker logs`> }).
 *      run removeContainerCommand(id, "app").
 *   6. after the last invocation: run copyConfigOutCommand(id, paths.savedConfig);
 *      run removeContainerCommand(id, "agent"); removeEscapingSymlinks(paths.workspace);
 *      moveWorkspaceToSaved(paths);
 *      result = runIsolationChecks({ transcript, paths: { workspaceRoot: CONTAINER_WORKSPACE,
 *        homeDir: CONTAINER_HOME }, configBefore: {}, configAfter: snapshotDirectory(paths.savedConfig),
 *        claudeJsonBefore: undefined, claudeJsonAfter: <parsed .claude.json or undefined> });
 *      result.voids non-empty -> void; log result.report. Then scrubSavedConfig(paths.savedConfig).
 *   7. await dropAttemptDatabase(adminUrl, db).
 */
export {
  cleanFailureOutput, truncateHeadWeighted, replaceAbsolutePaths,
  PATH_TOKEN, TEST_FILE_TOKEN, SERVER_LOG_HEADER, DEFAULT_MAX_LENGTH, DEFAULT_HEAD_SHARE,
  DEFAULT_SERVER_LOG_MAX_LENGTH, DEFAULT_KEEP_ROOTS,
  type CleanFailureOptions,
} from "./clean-failure-output.js";

export {
  parseTranscript, fileToolPaths, bashCommands,
  type ParsedTranscript, type ToolCall, type PathUse,
} from "./transcript.js";

export {
  runIsolationChecks, checkRepoAddressRequests, findRepoAddressMentions, containsRepoAddress,
  normalizeForSearch, findPathsOutsideWorkspace, describePathUses,
  checkConfigDirChanges, checkClaudeJsonKeys, diffSnapshots, globToRegExp,
  REPO_ADDRESS_PATTERNS, DEFAULT_PATH_ALLOWLIST, PACKAGE_CACHE_ALLOWLIST, SYSTEM_ALLOWLIST,
  CONTAINER_SCRATCH_ALLOWLIST, CONFIG_ALLOWLIST, CONFIG_DENYLIST, CLAUDE_JSON_GUARDED_KEYS,
  type VoidCheckInput, type IsolationResult, type RepoMention, type PathCheckOptions, type PathViolation,
  type DirSnapshot, type ConfigChange,
} from "./void-checks.js";

export {
  provisionAttemptDatabase, createAttemptDatabase, resetAttemptDatabase, dropAttemptDatabase,
  ensureAgentGroupRole, connectionString, newAttemptDbName, NAME_PREFIX, NAME_PATTERN, AGENT_GROUP_ROLE,
  type AttemptDatabase, type ConnectionTarget,
} from "./database.js";

export {
  attemptPaths, assertOutsideRepo, containerName, startAgentContainer, wrapAgentCommand,
  stopAgentProcesses, listConfigCommand, copyConfigOutCommand, removeContainerCommand,
  verificationCommand, findCredentials,
  AGENT_IMAGE, ATTEMPT_NETWORK, DB_HOST_IN_NETWORK, DB_PORT_IN_NETWORK, CONTAINER_WORKSPACE, CONTAINER_HOME,
  CONTAINER_CONFIG_DIR, CONTAINER_LABEL, CREDENTIAL_PATTERNS,
  type AttemptPaths, type Command, type VerificationStep,
} from "./container.js";

export {
  snapshotDirectory, removeEscapingSymlinks, moveWorkspaceToSaved, pruneSavedWorkspace, scrubSavedConfig,
  ACCOUNT_KEYS, ACCOUNT_FILES,
} from "./snapshot.js";

export { preflight, checkHostDatabaseUnreachable, checkDedicatedServerTimezone, HOST_ADDRESSES } from "./preflight.js";
