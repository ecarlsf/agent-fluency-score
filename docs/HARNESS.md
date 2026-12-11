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
- `--runs-root` defaults to `runs/v2`. `--keep-database` and `--remove-workspace` change what is cleaned up.
- `--agent stub --stub-script <file>` replays a canned transcript instead of running the agent. Use it to check the harness. `--starter-dir` swaps in another starter app.

One attempt is one (tool, task, repetition): a new workspace, a new database named from the attempt id, a new agent session. After the agent's first response the harness runs the verification procedure. If it fails, the failure output goes through `cleanFailureOutput` and is sent back in the same session, up to 3 times.

## Isolation interface

The harness takes everything environment-specific from the `Isolation` interface in `src/harness/isolation.ts`: create and drop the attempt database (and return its connection string and timezone), wrap the agent command, wrap the verification commands (`db_setup`, `build`, `dev`) so they can run inside an app container, give the URL the tests use, run a pre-flight check, report paths outside the workspace, and clean failure output. Only the random neutral id may reach anything the agent can see.

The host implementation (`hostTestIsolation`) does none of this. It is a test default for the stub agent, and `attempt --agent <real>` refuses to run until a real implementation is wired.

The agent, `db:setup`, `build` and `dev` run with `TZ=UTC`, and the harness refuses to run if the database reports a timezone other than UTC.

The real adapter settles when the agent process exits, after a short drain of its output, then kills the agent's process group. A result event that arrived before any cap decides the outcome.

The default `cleanFailureOutput` (`src/harness/isolation.ts`) replaces absolute paths with `<path>/<last segment>` and cuts the text to 4000 characters (two thirds head, one third tail). The isolation layer is expected to supply the final rule through the `Isolation` interface in the same file.

The old v1.0 commands are kept as `legacy-*`. They read and write `runs/v1.0/`. `aggregate` regenerates `runs/v1.0/AGGREGATE.md`.

Unit tests: `cd cli && npm run test:unit`. They use a tiny fixture app and need PostgreSQL on the default host. Attempt tests are skipped if it cannot be reached.
