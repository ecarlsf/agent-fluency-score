# Run log format (v2)

One attempt writes one directory. This document says exactly what is in it. Analysis scripts should rely on nothing else.

Status: matches `cli/src/harness/record.ts`. `schemaVersion` is 1. Any change to a field's meaning raises it.

## Layout

```
runs/v2/<category>/<tool>/task<N>/rep<R>/
  attempt.json                  the record described below (latest attempt for this slot)
  transcript-inv<K>.jsonl       one per invocation K = 1, 2, ...
  stderr-inv<K>.txt             the agent process's stderr, one per invocation
  verify-after-inv<K>.log       full output of every verification step run after invocation K
  previous/<attemptId>/...      files of earlier attempts for this slot, moved here when it is re-run
```

- `category` is `orm`. `tool` is `prisma`, `drizzle`, `kysely` or `typeorm`.
- A re-run of the same (tool, task, rep) gets a new `attemptId`. The old attempt's files move, unchanged, into `previous/<old attemptId>/`. To list every attempt for a slot, read `rep<R>/attempt.json` and `rep<R>/previous/*/attempt.json`.
- `attempt.json` is written at the start (`status: "running"`) and rewritten after each invocation and each verification. An attempt that crashed or was killed from outside stays at `"running"` or ends with `harnessError` set.
- Workspaces are not stored here. They live under the work root, outside the repository, in `<workRoot>/<neutralId>/app`. The `neutralId` is random. Nothing the agent can see (workspace path, database name, `.env`) contains the tool, task, repetition or attempt id; those appear only in these harness-side files.
- v1.0 data is in `runs/v1.0/` and has a different format.

## Times, numbers and nulls

- All times are ISO 8601 UTC strings. All durations are milliseconds. All costs are US dollars, as reported by the agent.
- `null` means "not known or not applicable". It never means zero.

## `attempt.json`

### Identity

| Field | Type | Meaning |
|---|---|---|
| `schemaVersion` | number | Format version. 1. |
| `status` | `"running"` \| `"finished"` | `finished` once the harness completed its final write. |
| `attemptId` | string | `<tool>-t<task>-r<rep>-<UTC stamp>-<6 hex>`. Unique. Harness-side only; it is never used for a path or name the agent can see. |
| `category`, `tool` | string | As in the path. |
| `task`, `rep` | number | Task number (1 to 5) and repetition number. |
| `startedAt`, `endedAt` | string, string \| null | Attempt start and end. `endedAt` is null while running. |

### `model`

| Field | Meaning |
|---|---|
| `requested` | The `--model` value. Always set. |
| `observed` | The model with the highest summed `costUSD` in the invocations' `modelUsage`; if no usage was reported, the most frequent model in the transcript's assistant events; else null. This is the "main model". |
| `allObserved` | Sorted list of every model seen in `modelUsage` or assistant events, across all invocations. More than one entry is normal (the agent may use a small model for side tasks). |

### `agent`

| Field | Meaning |
|---|---|
| `adapter` | `claude` (the real agent) or `stub`. |
| `cliVersion` | The version the agent reported in its own init event, from where it ran. If it reported none: the output of `claude --version` on the host, taken at the start, or null if that failed. For the stub, the version string from the stub script. |
| `effort` | The `--effort` value passed to the agent, or null if none was passed (agent default). |

### `limits`

| Field | Meaning |
|---|---|
| `maxResponses` | Cap on model responses per invocation, or null for none. |
| `wallClockMs` | Wall-clock cap per invocation. Default 2,700,000 (45 minutes). |
| `maxRecoveryCycles` | 3. |

### `environment`

| Field | Meaning |
|---|---|
| `node` | `process.version` of the harness process. |
| `agentNode` | Node.js version where the agent and the app's commands run. Under container isolation this is the image's Node.js, not the host's. |
| `postgres` | Database server version; null if it could not be read. |
| `postgresTimezone` | `show timezone` as seen by a connection to the attempt database. The harness refuses to run (records `harness_error`, never starts the agent) unless it is UTC. |
| `os` | Platform, kernel release and architecture. |
| `starterAppGitHash` | Hash of the last commit that touched the starter app directory; null if unknown. |
| `starterAppTreeHash` | Git tree hash of the starter app directory at HEAD; null if unknown. |
| `starterAppDirty` | True if the starter directory had uncommitted changes when the attempt began. A true value means the hashes do not describe what was copied. |
| `harnessGitHash` | `HEAD` of this repository. |
| `harnessDirty` | True if `cli/src` had uncommitted changes. |

### `workspace`

`path`: absolute workspace path as the harness first created it. With the container implementation the workspace is moved after the attempt; the new place is `isolation.checks.savedWorkspace`. `database`: attempt database name: `app_<8 hex>` for the container implementation, `db_<neutralId>` for the host test implementation; empty if the attempt stopped before creating one (dropped at the end unless `--keep-database`). `neutralId`: the random id (10 hex characters).

The agent, `npm run db:setup`, `npm run build` and `npm run dev` all run with `TZ=UTC`. An isolation layer that runs them in a container must pass `TZ=UTC` through.

### `isolation`, `toolUse`

| Field | Meaning |
|---|---|
| `isolation.name`, `isolation.testDefault` | Which implementation ran. `testDefault: true` is the host implementation, which does no isolation and is for the stub agent only. |
| `isolation.preflightOk` | Result of the layer's pre-flight check, or null if it has none. A failed pre-flight stops the attempt before any file is written. |
| `isolation.outsidePaths` | Paths outside the workspace reported by the isolation layer, or null if it reports none. Recorded, never scored. |
| `isolation.checks` | From the isolation layer's finish step, or null: `voids` (reasons the isolation checks say to void the attempt; empty means none; the void script reads this), `report` (repository-address mentions, paths outside the workspace, removed symlinks, scrubbed configuration keys), `savedWorkspace` (where the workspace was moved), and `error` if the finish step itself failed (then `outcome.harnessError` is true). |
| `toolUse.packages[]` | For each npm package that counts as the tool (`harness/toolcheck.ts`): `inDependencies` (in the workspace `package.json` `dependencies`) and `importedUnderSrc` (imported or required in a source file under `src/`). Recorded after the attempt, never used to score it. |

### `invocations[]`

One entry per agent invocation, in order. The first is the task prompt in a fresh session. Each later one is a recovery message resumed in the same session.

| Field | Type | Meaning |
|---|---|---|
| `index` | number | 1-based. Matches `transcript-inv<index>.jsonl`. |
| `kind` | `"initial"` \| `"recovery"` | |
| `prompt` | string | The full text sent. |
| `sessionId` | string \| null | Session id seen in the stream. |
| `exitReason` | see below. A result event that arrived before any cap decides it: `completed` or `error`, never `cap_reached`. | |
| `capKind` | `"responses"` \| `"wallclock"` \| null | Which cap ended it, if any. |
| `exitCode`, `signal` | number \| null, string \| null | Of the agent process. A stub invocation ended by a cap has `signal: "SIGTERM"`. |
| `startedAt`, `endedAt`, `durationMs` | | Wall time of this invocation. |
| `costUsd` | number \| null | The cost of this invocation alone. The `result` event of a resumed invocation reports the **running total of its session**, so the harness subtracts what the invocation before it reported. **Null when no result event arrived** (killed, capped, crashed), or when the running total went down or cannot be compared. Never replaced by zero, never guessed. |
| `reportedCostUsd` | number \| null | `total_cost_usd` exactly as the `result` event gave it. |
| `modelUsage` | object \| null | This invocation's own usage, worked out in the same way from the result event's `modelUsage`, keyed by model id: `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `webSearchRequests`, `costUSD` (number or null). Tokens are taken from here and never from the top-level `usage` field, which under-reports. |
| `mainModel` | string \| null | Highest-`costUSD` model of this invocation. |
| `modelsObserved` | string[] | |
| `responseModels` | string[] | Models seen in this invocation's assistant events. |
| `modelResponses` | number | Count of distinct assistant message ids in the transcript. (The stream emits one event per content block; they share an id.) Counted whether or not a result arrived. |
| `toolCalls` | object | Count of `tool_use` blocks by tool name, from the transcript. Includes calls made by sub-agents if the stream carries them. |
| `webSearches`, `webFetches` | number | Calls to the `WebSearch` and `WebFetch` tools, from the transcript. |
| `fetchedUrls` | string[] | The `url` input of each `WebFetch` call, in order. Web searches' queries are in the transcript. |
| `resultSubtype`, `isError`, `resultText` | | From the result event. `resultText` is cut to 5000 characters. All null without a result event. |
| `apiDurationMs`, `numTurns` | number \| null | From the result event, as reported. Not used for the study's measures. |
| `transcriptFile`, `stderrFile` | string | File names in the same directory. |

`exitReason`:

| Value | Meaning |
|---|---|
| `completed` | A result event arrived with `is_error: false` and the process exited 0. |
| `cap_reached` | The harness stopped it at `capKind`. No cost is available. |
| `killed` | The process ended by a signal that the harness did not send, with no result event. |
| `error` | A result event with `is_error: true`, or a non-zero exit, or the process ended with no result event and no signal. Rate-limit and service errors appear here; the text is in `resultText` and the transcript. |

### `verifications[]`

One entry per run of the verification procedure. Entry `i` follows the invocation numbered `afterInvocation`. No verification runs after an invocation that did not complete.

| Field | Meaning |
|---|---|
| `afterInvocation` | 1-based invocation index. |
| `startedAt`, `endedAt` | |
| `passed` | True if every step passed. |
| `failedStep` | Name of the first failing step, or null. |
| `failedPhase` | For a failure in `tests`, or in `start_app` after a restart: the phase name. Else null. |
| `steps[]` | `name`, `ok`, `exitCode` (null for steps with no exit code), `timedOut`, `durationMs`, and `phase` for test and restart steps. |
| `logFile` | File name of the full step output. It also holds the app's server log at the time a test phase failed. |
| `harnessFault` | True if the failure is the harness's own (database reset failed, missing manifest, harness exception) and not the agent's work. |
| `warmups[]` | Requests made after each app start, before the tests: `path`, `status` (HTTP status, or null if the request failed or hit the fixed 120 second limit), `durationMs`, `afterRestartBefore` (null for the first start, else the phase name). They run outside every test timeout. |

Step names, in order: `stop_processes`, `db_reset`, `db_setup`, `build`, `start_app`, then for each test phase an optional `restart_app` and then `tests`. A failure inside the harness itself is `verify_error`. The run stops at the first failing step. Steps after it are absent.

### `outcome`

| Field | Meaning |
|---|---|
| `unaided` | `"pass"` if verification after the first invocation passed. `"fail"` otherwise, including when the first invocation hit a cap, was killed or errored. Null if the harness failed before a verdict (see `harnessError`). |
| `recovered` | `"n/a"` when `unaided` is `"pass"`, or when the first invocation did not complete (no recovery is tried). `"pass"` if a later verification passed. `"fail"` otherwise, including when a cap, kill or error ended a recovery invocation. |
| `cyclesUsed` | Number of recovery messages sent (0 to 3). |
| `passed` | `unaided == "pass"` or `recovered == "pass"`. Null when `harnessError` is true: such an attempt has no verdict. |
| `harnessError` | True if the harness, not the agent, failed. The attempt is a void candidate and is never a fail. `costToPass` is null. |
| `costUsd` | Sum of `costUsd` over all invocations, null costs counted as 0. Null only if there were no invocations. |
| `costComplete` | True if every invocation reported a cost. |
| `costToPass` | `costUsd` if `passed` and `costComplete`, else null. This is the primary outcome of the study. |
| `capReached` | True if any invocation ended by a cap. |
| `capKind`, `capInvocation` | Which cap and which invocation index (first one that hit a cap). |
| `endReason` | One of: `passed_unaided`, `passed_recovered`, `failed_after_recovery` (3 cycles used, still failing), `cap_reached`, `agent_killed`, `agent_error`, `missing_cost` (completed but reported no cost), `no_session` (completed but no session id to resume), `harness_error` (database timezone not UTC, a failing pre-flight inside the attempt, a harness-side verification fault or an exception; details in `harnessError` at the top level). |

An attempt that ends for `cap_reached`, `agent_killed`, `agent_error`, `missing_cost`, `no_session` or `harness_error` is never counted as a pass by the harness. Deciding whether it is a non-pass or a void is the job of the void script.

### `totals`

Sums over all invocations.

| Field | Meaning |
|---|---|
| `modelResponses`, `webSearches`, `webFetches` | Sums. |
| `toolCalls` | Counts by tool name, summed. |
| `fetchedUrls` | Concatenated. |
| `tokensByModel` | Per model: `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, summed from `modelUsage`. |
| `agentWallMs` | Sum of invocation durations. |
| `attemptWallMs` | Whole attempt, including verification. |

### `harnessError`

Null, or the stack trace of an exception inside the harness. If set, `outcome.endReason` is `harness_error`.

### `installedVersions`

Read after the attempt, from the workspace. Null if there was no `package.json`.

| Field | Meaning |
|---|---|
| `packageJson` | True. |
| `lockfile` | `package-lock.json`, or the name of another lockfile found (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`), or null. Only `package-lock.json` is parsed. |
| `dependencies`, `devDependencies` | Map from package name to `{ "declared": <range in package.json>, "locked": <version in lockfile or null> }`. Direct dependencies only. |

## Transcript files

`transcript-inv<K>.jsonl` is JSON Lines. Each line is written the moment the data arrives, so a killed invocation still leaves a transcript. Every line has `t`, the harness's receive time, then one of:

| Shape | Meaning |
|---|---|
| `{"t":..., "harness":"invocation_start", "model", "effort", "resume", "maxResponses", "wallClockMs"}` | First line. |
| `{"t":..., "event": {...}}` | One stream-json event from the agent, unchanged. |
| `{"t":..., "raw": "..."}` | A stdout line that was not JSON. |
| `{"t":..., "harness":"cap_reached", "kind"}` | The harness hit a cap and is stopping the agent. |
| `{"t":..., "harness":"invocation_end", "exitReason", "capKind", "exitCode", "signal"}` | Last line. Absent if the harness itself died. |

The agent's events carry no timestamps of their own, so `t` is the only clock for the "5 minutes with no event" rule. An invocation is open from its `invocation_start` line to its `invocation_end` line.

## Test suite contract (how verification finds tests)

`--tests-dir` holds one directory per task: `task<N>/manifest.json`.

```json
{ "phases": [
  { "name": "seed-values", "command": ["npx", "playwright", "test", "seed.spec.ts"] },
  { "name": "write", "command": ["npx", "playwright", "test", "write.spec.ts"] },
  { "name": "read-after-restart", "command": ["npx", "playwright", "test", "read.spec.ts"], "restartBefore": true, "timeoutMs": 300000 }
] }
```

- Phases run in order, with the working directory `<testsDir>/task<N>/`.
- Each command gets `BASE_URL`, `APP_DIR` (workspace), `DATABASE_URL`, `TASK`, `PHASE`. A phase passes when it exits 0. The first failing phase ends verification.
- `restartBefore: true` makes the harness stop the app and start it again, with the same database, before that phase. This is how a test checks that a written record survives a restart.
- The app is started with `npm run dev` with `PORT` set to a free port, and is considered up when it answers any HTTP request on `/`.
- Optional `"warmup": ["/api/projects", ...]` in the manifest lists paths requested once after each app start, before the tests, outside any test timeout.
- When a test phase fails, the recovery message holds the cleaned test output and, after it, the cleaned last 3000 characters of the app's server log.
