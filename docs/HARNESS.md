# Harness

How to run one attempt. The study design is in `DESIGN.md`. The log format is in `RUN_LOG_FORMAT.md`.

```bash
cd cli
npx tsx src/index.ts attempt -c orm -t drizzle --task 1 --rep 1 \
  --model <model id> --effort <level> \
  --work-root /path/outside/the/repo --tests-dir /path/to/tests
```

- `--model` is required. The command refuses to run without it.
- `--work-root` (or `AFS_WORK_ROOT`) is required and must be outside the repository. The workspace is `<work-root>/<attemptId>/app`, a copy of the starter app.
- `--tests-dir` (or `AFS_TESTS_DIR`) is required. Layout: see "Test suite contract" in `RUN_LOG_FORMAT.md`.
- `--max-responses` caps model responses per invocation. `--wall-clock-minutes` defaults to 45. Reaching either ends the attempt as a non-pass with no recovery.
- `--isolation container|host-test` picks the implementation (container for a real agent). `--preflight-host-db-port` changes the port the pre-flight probes for the host PostgreSQL (tests only).
- `--runs-root` defaults to `runs/v2`. `--keep-database` and `--remove-workspace` change what is cleaned up.
- `--agent stub --stub-script <file>` replays a canned transcript instead of running the agent. Use it to check the harness. `--starter-dir` swaps in another starter app.

One attempt is one (tool, task, repetition): a new workspace, a new database named from the attempt id, a new agent session. After the agent's first response the harness runs the verification procedure. If it fails, the failure output goes through `cleanFailureOutput` and is sent back in the same session, up to 3 times.

## The study runner

It works through the schedule, one `attempt` at a time.

```bash
cd cli
npx tsx src/index.ts study --schedule ../runs/v2/schedule.json \
  --tests-dir /path/to/tests --work-root /path/outside/the/repo \
  [--runs-root ../runs/v2] [--max-attempts N] [--max-hours H] [--dry-run]
```

The session rule picks each attempt (`ANALYSIS.md`). The runner does not keep its own state. It reads the records each time. Model, effort, response cap and wall clock are fixed in `src/analysis/constants.ts`.

It will not start if the schedule is unsound, tracked files are uncommitted, `CLAUDE_CODE_OAUTH_TOKEN` is unset, the work root is inside the repository, the tests folder is missing, or another runner holds `<runs-root>/.study.lock`. It warns if containers other than `appdb` are running. `--dry-run` shows the next attempt and its command. It runs nothing.

**The whole study** is `cli/scripts/study.sh`. It runs the command above in sessions of 10 scheduled attempts until all 100 slots are valid. It only runs on the tag `v2-freeze`. When a usage window is full, it waits and tries again every 10 minutes. Ctrl-C finishes the running attempt, closes the session and ends the script.

```bash
cd cli
CLAUDE_CODE_OAUTH_TOKEN=... scripts/study.sh /path/to/tests /path/outside/the/repo
```

It keeps the log in the work root and stops the machine from idling to sleep. If you use the `study` command directly, do both yourself, as below.

Start it from a separate terminal window, not a terminal panel inside another app. In the rehearsal, restarting the app that held the panel killed the runner and the attempt. Keep a copy of the output: add `2>&1 | tee -i -a <log file outside the repository>`. The `-i` keeps the log alive through Ctrl-C. On a Mac, put `caffeinate -i` in front so the machine does not sleep.

**It ends the session** with the closing sentinel, then exits 0:

- after `--max-attempts` scheduled attempts (sentinels do not count; re-runs do);
- after `--max-hours`, once the running attempt is done;
- when all 100 slots are valid;
- on Ctrl-C, after the running attempt;
- when the last `rate_limit_event` shows a usage window at 0.90 or more. No new session opens until that window resets.

**It stops at once**, with no closing sentinel and a non-zero exit:

- on a rate-limit or service void;
- on a harness error, including a failed pre-flight;
- after two void attempts in a row;
- on a second Ctrl-C, which also kills the running attempt.

Fix the cause and run the same command again. Within an hour of the last attempt, the runner carries on in the same session. After that it closes the old session with its sentinel and opens a new one. An attempt that was cut off still says `running`. The runner removes its containers and runs it again. Its database and work folder stay behind. Other attempts cannot read them. Do not run `attempt` by hand while the runner is running. Commit the records when the study is over, not between sessions: a re-run moves the old record, and the runner will not start while a tracked file has changed.

## Isolation

The harness takes everything environment-specific from the `Isolation` interface in `src/harness/isolation.ts`. Two implementations exist:

- `container-per-attempt` (`src/harness/container-isolation.ts`, the default for a real agent). It connects the harness to `src/isolation/` and `docs/ISOLATION.md`: one container per attempt that mounts only the workspace; the agent's invocations run as `docker exec` into it; a dedicated PostgreSQL server (`cli/scripts/isolation/start-db.sh`) with one role and database per attempt; verification commands (`db:setup`, `build`, `dev`) run in app containers from the same image; the tests run on the host against `127.0.0.1:<port>`; failure output goes through the fixed cleaner; after the attempt the configuration folder is copied out, escaping symlinks are removed, the workspace is moved to `<work-root>/saved/<id>/workspace`, the void checks run and the saved configuration is scrubbed.
- `host-test-default` (`hostTestIsolation`). No isolation at all. It exists so the harness can be tested with the stub agent. `attempt --agent claude --isolation host-test` is refused.

Use the container implementation for a stub run with `--isolation container`. It needs the setup in `docs/ISOLATION.md` section 7: the agent image, `start-db.sh`, and the host PostgreSQL stopped (step 4). The admin URL comes from `AFS_ISO_ADMIN_URL`, or from `~/.config/afs-iso/pg-admin-password` and port 55432. A real agent also needs `CLAUDE_CODE_OAUTH_TOKEN` in the harness's environment.

What the interface asks of an implementation, in order of use: `preflight` (any problem ends the attempt as `harness_error` before anything is created), `databaseServerVersion`, `workspacePath`, `createDatabase` (returns the connection string and the timezone, which must be UTC), `prepareAttempt`, `wrapAgentSpawn`, `stopAgentProcesses`, `resetDatabase`, `wrapVerifyCommand`, `appBaseUrl`, `stopApp`, `cleanFailureOutput`, `finishAttempt` (returns outside paths, void reasons, a report and where the workspace was saved), `dropDatabase`. Only the random neutral id may reach anything the agent can see.

The pre-flight of the container implementation refuses to start while the host's own PostgreSQL answers from a container, and checks that the dedicated server runs on UTC.

The agent, `db:setup`, `build` and `dev` run with `TZ=UTC`, and the harness refuses to run if the database reports a timezone other than UTC.

The real adapter settles when the agent process exits, after a short drain of its output, then kills the agent's process group (and asks the isolation layer to stop what is left inside the container). A result event that arrived before any cap decides the outcome.

The host default `cleanFailureOutput` (`src/harness/isolation.ts`) replaces absolute paths with `<path>/<last segment>` and cuts the text to 4000 characters (two thirds head, one third tail). The container implementation uses the fixed rule in `src/isolation/clean-failure-output.ts` (docs/ISOLATION.md section 5), which also appends the cleaned app server log.

The old v1.0 commands are kept as `legacy-*`. They read and write `runs/v1.0/`. `aggregate` regenerates `runs/v1.0/AGGREGATE.md`.

Unit tests: `cd cli && npm run test:unit` runs both test folders. They use a tiny fixture app. Attempt tests need PostgreSQL on the default host and skip with a message if it cannot be reached. `test-unit/container-e2e.test.ts` runs the stub agent through a real container and the dedicated database server, and skips with a message only when Docker, the agent image or the server settings are missing.
