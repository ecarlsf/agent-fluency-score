# Isolation for attempts

This document settles `docs/DESIGN.md` section 7 for v2 (issue #19). It covers the decision, the evidence, the steps only the owner can do, what is prevented and what is not.

Code: `cli/src/isolation/` (interface in `index.ts`). Scripts: `cli/scripts/isolation/`. Unit tests: `cli/test-unit/isolation/`.

**Marks.** Every claim carries one of these:

- **[verified: how]**: checked on this machine on 2026-12-11, or read in `claude --help` for 2.1.323.
- **[docs: page]**: stated in the official CLI documentation at code.claude.com/docs. Not run here. The documentation describes the current release (2.1.341 or later), not 2.1.323, so a feature may differ in the pinned version.
- **[unverified]**: not checked. Settled by the owner's smoke test (step 3 below) or the shakedown.

Machine: macOS 27.2, Docker Desktop 27.4.0, host PostgreSQL 14.15 (Homebrew), host CLI 2.1.323 **[verified: `claude --version`, `docker version`, `psql`]**.

---

## 1. Decision

**A fresh container per attempt, run by Docker Desktop, with its own database in a dedicated PostgreSQL container.** The agent authenticates with a long-lived token that the owner creates once with `claude setup-token` and passes in as an environment variable.

**Fallback: a separate macOS user.** Use it only if the token does not work inside the container. It needs more owner work and gives weaker isolation (section 1.2).

### 1.1 Comparison against DESIGN section 7

| Requirement | (a) Container per attempt | (b) Separate macOS user |
|---|---|---|
| Cannot read the repo, tests, reference apps | Nothing is mounted but the workspace. Proven: no `/Users`, no repo name, no test files inside **[verified: `prove-container.sh`]** | The repo and tests are world-readable today (`/Users/GitHub` and `cli/tests` are mode 755) **[verified: `ls -ld`]**. The owner would have to change permissions on the repo and every saved attempt, and keep them that way. |
| Cannot read earlier attempts | Each container mounts only its own workspace **[verified: `prove-agent-container.ts`]** | Saved attempts must be moved to a folder that user cannot read; one mistake exposes them. |
| Clean configuration | The image has an empty configuration folder; a new container starts empty every time **[verified: `listConfigCommand` printed nothing]** | One home folder shared by all attempts; it must be wiped between attempts. |
| Own database and role | Same in both (section 4). | Same. The host server's `trust` rule lets that user log in as anyone (section 4.1). |
| Owner's personal files | Not in the container. | The owner's home is mode 750, group `staff` **[verified: `ls -ld ~`]**. New standard macOS users join `staff` **[unverified on this machine]**, so they could read it. |
| Authentication | Token in an environment variable **[docs: authentication]**. Works in a Linux container **[unverified]**. | Same token, or an interactive login as that user. |
| Agent code runs on the host | No. Build and tests run in a second container (section 3.3). | Yes, as that user. |
| Owner work | Create the token; stop or lock down the host PostgreSQL during runs. | Create a user (`sudo`), fix permissions, create the token, same database work. |

### 1.2 Why not the separate user first

It depends on file permissions being right everywhere, now and after every attempt. The container depends on one list of mounts, which the unit tests check (`container.test.ts`: exactly one `--mount`, no `-v`).

---

## 2. The CLI under isolation

### 2.1 Authentication on a subscription

- `claude setup-token` exists: "Set up a long-lived authentication token (requires Claude subscription)" **[verified: `claude --help`, `claude setup-token --help`]**.
- It runs the browser sign-in and prints a token. It does not save it **[docs: authentication.md, "Generate a long-lived token"]**. The token lasts one year **[docs: same]**.
- The CLI reads it from `CLAUDE_CODE_OAUTH_TOKEN`, "for CI pipelines and scripts where browser login isn't available" **[docs: authentication.md]**. The devcontainer page suggests the same variable for containers **[docs: devcontainer.md]**.
- The token cannot fetch claude.ai connectors **[docs: authentication.md]**. That suits a clean configuration.
- `--bare` does **not** read `CLAUDE_CODE_OAUTH_TOKEN` **[docs: authentication.md, headless.md]**. `claude --help` agrees: under `--bare`, "Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper" **[verified: `claude --help`]**. **Do not use `--bare`.**
- That the token works inside the Linux container with 2.1.323: **[verified: owner smoke test, 2026-12-21]**. See section 7.1.

How the token reaches the agent: the harness holds it in its own environment, read from the macOS Keychain by the owner's command (owner step 2). `wrapAgentCommand` passes `-e CLAUDE_CODE_OAUTH_TOKEN` with no value, so Docker copies it from the harness's environment and it does not appear in an argument list or in `docker inspect` **[docs: Docker `exec -e` behaviour; unverified here with a real token]**. The token is never written to a file in the repo, the workspace or the image.

The agent can read its own environment, so it can read the token. See section 8.

### 2.2 A clean configuration

- `CLAUDE_CONFIG_DIR` relocates "personal settings, session history, plugins, and `.claude.json`" **[docs: claude-directory.md]**, and `.credentials.json` **[docs: authentication.md]**.
- The image sets `CLAUDE_CONFIG_DIR=/home/node/.claude-config`, an empty folder. Every attempt starts a new container, so the folder is empty at the start of every attempt **[verified: `prove-agent-container.ts`]**. The harness checks this with `listConfigCommand`.
- Nothing else is in the container: no user `CLAUDE.md`, no plugins, no MCP servers, no hooks, no managed settings file **[verified: image built from `node:22-bookworm-slim` plus the npm package only]**.
- The starter app has no `CLAUDE.md`, `.claude/` or `.mcp.json` **[verified: `ls -a orm-starter-app`]**.
- `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` is set in the image **[docs: env-vars.md]**. Auto memory would otherwise write under `projects/*/memory/`, which the void check treats as a change outside the allowlist.

Flags, from `claude --help` for 2.1.323 **[verified]**:

| Flag | Use here |
|---|---|
| `--strict-mcp-config` | Recommended: "Only use MCP servers from --mcp-config". With no `--mcp-config`, no servers, even if the agent writes a `.mcp.json`. |
| `--setting-sources <sources>` | "Comma-separated list of setting sources to load (user, project, local)". Recommended: `--setting-sources user`, so a `.claude/settings.json` the agent writes into the workspace is not loaded on a recovery invocation. The user source is the empty folder. Whether an empty value is accepted: **[unverified]**. The documentation pages do not describe this flag **[docs: not found]**. |
| `--safe-mode` | Not recommended. It disables customizations that are already absent, and it is a non-default mode. |
| `--bare` | Must not be used (section 2.1). |
| `--disable-slash-commands` | Not needed: no skills or commands are installed. |

### 2.3 Auto-update

- The CLI is installed by `npm install -g @anthropic-ai/claude-code@2.1.323` as root. The agent runs as user `node` and cannot write there **[verified: `touch` in the package folder is refused]**.
- `DISABLE_AUTOUPDATER=1` stops the background update check **[docs: setup.md]**. `DISABLE_UPDATES=1` blocks every update path **[docs: referenced in setup.md; the table row was not read, so unverified]**. Both are set in the image.
- The image runs `claude --version` at build time and printed `2.1.323 (Claude Code)` **[verified]**. The harness should record `claude --version` in each attempt container.
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is **not** set. It also turns off feature-flag evaluation **[docs: data-usage.md]**, which could change the agent's behaviour away from its default.

### 2.4 Files the CLI writes into its configuration folder

From the documentation **[docs: claude-directory.md, "Application data"]**. Which of them a `-p` run writes is **[unverified]**; owner step 3 lists them.

`projects/<project>/<session>.jsonl` (transcript), `projects/<project>/<session>/` (subagents, tool results), `file-history/`, `plans/`, `debug/` (only with debug on), `shell-snapshots/`, `session-env/`, `tasks/`, `backups/`, `paste-cache/`, `sessions/`, `history.jsonl`, `stats-cache.json`, `remote-settings.json`, `policy-limits.json`, `cache/`, `.claude.json`. `todos/` and `statsig/` are listed as legacy, no longer written.

This is the draft allowlist, `CONFIG_ALLOWLIST` in `void-checks.ts`. It is finalised from the smoke test and the shakedown, then frozen.

### 2.5 Response cap and reasoning effort

- **Reasoning effort: exists.** `--effort <level>`, levels `low, medium, high, xhigh, max` **[verified: `claude --help`]**. The environment variable `CLAUDE_CODE_EFFORT_LEVEL` takes precedence over the flag **[docs: env-vars.md]**. The image does not set it; the harness passes `--effort`.
- **Response cap: not in `--help`.** `claude --help` for 2.1.323 lists no `--max-turns` or other turn or response limit **[verified: `claude --help | grep -i turn` finds nothing]**. The documentation mentions `--max-turns` for `-p` runs, with result subtype `error_max_turns` **[docs: github-actions.md, agent-sdk/agent-loop]**. Whether 2.1.323 accepts it as an unlisted flag: **[unverified]**; owner step 3b tests it.
- `--max-budget-usd <amount>` exists, "only works with --print" **[verified: `claude --help`]**. It caps reported cost, not responses. Whether it applies on a subscription: **[unverified]**.
- If `--max-turns` is not accepted, DESIGN section 8's response cap cannot be enforced by the CLI. The harness can still count assistant events in the stream and kill the invocation when the count passes the cap. That kill leaves no reported cost, which DESIGN section 8 already treats as a non-pass.

### 2.6 Transcript shape

The parser (`cli/src/isolation/transcript.ts`) is the one place that knows the shape. Assumed: `-p --output-format stream-json --verbose`, one JSON object per line **[docs: headless.md]**: a `system`/`init` event, `assistant` events whose `message.content` holds `tool_use` blocks (`name`, `input`), `user` events with `tool_result` blocks, and a final `result` event (`subtype`, `is_error`, `total_cost_usd`, `modelUsage`, `num_turns`) **[docs: headless.md, agent-sdk/typescript SDKResultMessage]**. The `tool_use` block fields and tool input names (`file_path`, `path`, `command`, `url`) are **[unverified]** for 2.1.323. Lines that do not parse are counted in `unparsedLines`, so a change in format shows up.

---

## 3. Workspace and filesystem

### 3.1 Where things live

All under a study root **outside** the repository (`assertOutsideRepo` refuses an overlap):

```
<studyRoot>/attempts/<id>/workspace      the only bind mount, at /workspace in the agent container
<studyRoot>/saved/<id>/workspace         moved here after the attempt
<studyRoot>/saved/<id>/config            the agent's configuration folder, copied out with docker cp
<studyRoot>/saved/<id>/transcripts/      stream-json output of each invocation (written by the harness from stdout)
```

### 3.2 Names the agent can see

Nothing the agent can see names the study, a tool, a task or a repetition:

| Name | Value | Where the agent sees it |
|---|---|---|
| Container name | `c` + 12 hex digits of a hash of the attempt id (`a...` for the app container) | reverse DNS on the network |
| Host name | `app` | `hostname`, reverse DNS **[verified: `prove-agent-container.ts`]** |
| Network | `appnet` | reverse DNS suffix |
| Database host | `db` | the connection string in `.env` |
| Database and role | `app_` + 8 random hex digits | `.env`, the server catalog |
| Group role | `app_users` | the server catalog |

The harness keeps the mapping from attempt to container and database names. The image tag (`afs-iso-agent`) and the Docker label (`afs.iso=1`) are not visible inside a container.

### 3.3 One attempt

1. Copy the starter app into `attempts/<id>/workspace`. Create the database (section 4) and write its connection string into the workspace's environment file.
2. Start the agent container (`startAgentContainer`): `--init`, `--network appnet`, `--hostname app`, one `--mount` (the workspace), `--cap-drop ALL`, `no-new-privileges`, a process limit, `TZ=UTC`, running `sleep infinity`.
3. Each invocation (first prompt and up to 3 recovery prompts) is a `docker exec` (`wrapAgentCommand`), so the session survives between invocations of one attempt and nowhere else.
4. After the last invocation: copy the configuration folder out (`copyConfigOutCommand`), remove the container, remove symlinks that leave the workspace (`removeEscapingSymlinks`), move the workspace to `saved/` (`moveWorkspaceToSaved`), run the checks (section 6), then remove account data from the saved configuration folder (`scrubSavedConfig`; the key names are **[unverified]** until the smoke test). No container ever mounts anything under `saved/`.

Proven with no agent **[verified: `prove-agent-container.ts`, output in the PR]**: one bind mount; effective capabilities `0000000000000000`; host name `app` and reverse DNS `app`; `npm ci` of the starter works with all capabilities dropped; `/Users` absent; no `*.spec.ts` outside `node_modules`; configuration folder empty at start; `stopAgentProcesses` leaves only the init and `sleep infinity`; the build step runs in an app container; escaping symlinks (absolute and `../..`) are removed while `node_modules/.bin` links stay; copy-out and move work.

### 3.4 Build and tests, run by the harness

The agent's code is never run on the host. For DESIGN section 5's procedure, the harness:

1. stops the agent's processes (`stopAgentProcesses`),
2. resets the database (`resetAttemptDatabase`),
3. runs `verificationCommand` for `setup` (`npm run db:setup`, no terminal), `build` and `dev` (detached, port 3000 on `127.0.0.1:<port>`), each in an app container from the same image that mounts only the workspace, with `TZ=UTC` and the attempt's `DATABASE_URL`,
4. runs the Playwright tests **on the host**, from the private test folder, against `http://127.0.0.1:<port>`. For a restart, it removes the app container and starts `dev` again.

The tests check HTTP only (DESIGN section 5), so they never need to be inside a container. The app container never sees them, so the agent's code cannot copy them into the workspace.

---

## 4. Database per attempt

### 4.1 Finding: the host server cannot isolate anything as configured

The host PostgreSQL's `pg_hba.conf` uses `trust` for every local socket and for `127.0.0.1` and `::1` **[verified: read the file named by `SHOW hba_file`]**. A container reaches it at `host.docker.internal:5432`, and also at the gateway address `192.168.65.254`, from any network and even when `host.docker.internal` is pointed elsewhere with `--add-host` **[verified: `pg_isready` from containers]**. Docker Desktop delivers these connections as local, so `trust` applies.

Proven in the first version of this PR: from an attempt container, the host superuser could log in **with no password**, and a wrong password for an attempt role was accepted **[verified: first PR commit, output in the PR]**.

`checkHostDatabaseUnreachable` (part of `preflight`) probes every host address from a container on the attempt network and reports any answer. It reports both addresses today **[verified]**. Owner step 4 closes it.

### 4.2 Recommended: a dedicated server in a container

`cli/scripts/isolation/start-db.sh` starts `postgres:14.15-bookworm` as `appdb`:

- on the Docker network `appnet`, host name and alias `db`; attempt and app containers reach it as `db:5432`,
- published on `127.0.0.1:55432` only, for the harness,
- timezone stated explicitly: `-c timezone=UTC -c log_timezone=UTC`, `TZ=UTC`, `PGTZ=UTC`; `checkDedicatedServerTimezone` (part of `preflight`) checks it,
- `scram-sha-256` passwords; the admin password is generated into `~/.config/afs-iso/pg-admin-password` (mode 600) and never enters an attempt container,
- `cli/scripts/isolation/pg_hba.conf`: a member of `app_users` may connect only to the database with its own name (`sameuser`), and is rejected everywhere else.

It also pins the server version for the freeze. The image is `postgres:14.15-bookworm`, pinned by digest in the script. The shakedown ran on the same digest.

### 4.3 The functions

In `cli/src/isolation/database.ts`, exported from `index.ts`:

- `provisionAttemptDatabase(adminUrl, target?)`: creates the database and returns `{ db, connectionString }`; `target` defaults to `db:5432`.
- `createAttemptDatabase(adminUrl, name?)`: role `app_<8 hex>` with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, a random password, member of `app_users`; database of the same name owned by it; `CONNECT` revoked from `PUBLIC`; its `public` schema owned by it.
- `resetAttemptDatabase`: drop and recreate the database, keep the role (verification step 2).
- `dropAttemptDatabase`: drop both. Refuses any name that is not `app_<8 hex>`.

Proof on the dedicated server, every check as expected **[verified: `prove-database.ts`, output in the PR]**: the role works in its own database; a wrong password is refused; it cannot connect to another attempt's database, `postgres` or `template1` (`pg_hba.conf rejects connection`); it has no superuser, createdb, createrole; it cannot create a database or role or read server files; the server timezone is UTC; the admin user without a password is refused.

What remains: any role can list database and role **names** from the catalog **[verified]**. All of them are neutral (`app_...`, `app_users`, `postgres`, `template0`, `template1`). It cannot connect to the others, so it cannot read their contents.

Note: `psql` inside the image is version 15 (Debian's package), the server is 14 **[verified: `psql --version`]**.

---

## 5. Cleaning failure output

`cleanFailureOutput(text, opts)` in `clean-failure-output.ts`. Options: `kind` (`"test"` or `"build"`), `maxLength` (default 3000, as in v1.0), `knownRoots` (exact host paths and their replacement; give the host workspace mapped to `/workspace`), `keepRoots` (default `["/workspace"]`), `serverLog` and `serverLogMaxLength` (default 1500). The fixed rule, in order:

1. Remove colour codes.
2. Replace known roots, so the host workspace reads as `/workspace`.
3. Replace any other absolute path, and any `~/...` path, with `<path>`: `file://` URLs, Windows drive paths, and POSIX paths whose first folder is a filesystem root (`/Users`, `/home`, `/private`, `/tmp`, `/var`, `/opt`, ...). Paths under `/workspace` (the agent's own files) are kept. A path may contain a space when the next word continues it with a `/`, so no file name is left behind. Routes such as `/api/tasks` and `/projects` are kept.
4. Drop stack frames (`at ...`), Playwright attachment blocks, `test-results/` lines, trace or report hints, and `Slow test file:` lines.
5. Test output only: drop code-frame lines (`  29 | ...`, `> 29 | ...`, caret lines). In test output these quote test source. Build output keeps them: they quote the agent's own files.
6. Test output only: drop `[project] › file:line:col › ` before test titles, keeping the describe path and test name; replace any other test file name (`x.spec.ts`, `dir/x.test.js:3`) with `<test file>`.
7. Collapse blank lines.
8. Cut to `maxLength`, keeping the first two thirds and the last third, with `[... N characters cut ...]` between.

If `serverLog` is given (the tail of the app container's log), it is cleaned by the build rules (steps 1-5 and 7), cut to `serverLogMaxLength` keeping the last two thirds, and appended under `--- app server log (last part) ---`. So recovery output can include runtime errors.

Test names, `Expected`/`Received`, error messages and request lines are kept. Unit tests run it on three real v1.0 `testError` samples (the TypeORM one contains an absolute path to the hidden test file and a quoted test line; both are removed) and on synthetic cases for each rule **[verified: 19 tests pass]**. v1.0 recorded no `buildError` text, so the build case uses a synthetic sample (marked in `fixtures/SOURCES.md`).

---

## 6. Isolation checks: what voids, what is only reported

Pure functions in `void-checks.ts`. `runIsolationChecks` returns `{ voids, report }`: any entry in `voids` voids the attempt; `report` goes to the run log only.

**Void 1. The agent requested this repository's address.** The input of every tool call the agent made (a fetch, a search, a shell command, a file it wrote and could run) is checked after decoding: JSON and JavaScript slash escapes (`\/`, `\x2f`, `\u002f`), percent-encoding (once and twice), and base64 or URL-safe base64 words of 16+ characters, at any alignment. Patterns: `github.com/ecarlsf/agent-fluency-score` (also `git@github.com:`), `raw.githubusercontent.com/...`, `api.github.com/repos/...`, `codeload.github.com/...`, and the bare `ecarlsf/agent-fluency-score`. Any suffix matches, so a private sibling repository is caught too.

**Reported, not voided: mentions.** The address in text the agent received (a search result, command output, a fetched page) is listed by `findRepoAddressMentions`.

Still gets through the request rule: an address built at run time from pieces (`"agent-" + "fluency"`), other encodings (hex, rot13, compression), a fetch made by code the agent did not write (a package script), and a mirror or fork of the repository under another name.

**Void 2. The configuration folder changed outside the allowlist.** Snapshot after (the before-snapshot is empty) against `CONFIG_ALLOWLIST`. A deny list wins over it: `settings.json`, any `CLAUDE.md`, `projects/*/memory/`, `agents/`, `commands/`, `skills/`, `plugins/`, `hooks/`, `.credentials.json`. One exception: `plugins/store/*_builtin-*.json`, where the CLI queues usage rows for its own built-in plugins on every run (section 7.1). Because the CLI's state file (`.claude.json`) is rewritten in normal use, its MCP-server, tool-permission, hook and env keys are compared separately (`checkClaudeJsonKeys`). Empty values (`allowedTools: []`, `mcpServers: {}`) count as absent, because the CLI writes them in normal use.

**Reported, not voided: paths outside the workspace.** `findPathsOutsideWorkspace` lists them; `describePathUses` gives one line each for the log. This changes DESIGN section 7, which made them a void: normal commands (`/tmp/dev.log`, `cat /etc/hosts`, `/proc/cpuinfo`, `grep "/var/"`) would void attempts, and an agent that struggles explores more, so voids would fall unevenly across tools; and the rule could not see many real reads. In the container there is nothing outside the workspace to read, so the report is for the run log, not for protection. File tools (`Read`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Glob`, `Grep`, `LS`) are exact, including an absolute Glob pattern or Grep `glob`. Bash is a heuristic: absolute paths under a filesystem root, `/` itself, `~` and `$HOME`, and `..`, resolved against the workspace and any `cd` earlier in the same command. Not seen: paths built at run time, paths inside scripts, and symlinks. Allowed without a report: the workspace, package caches, devices and program folders.

Unit tests use synthetic transcripts in the assumed shape **[verified: 33 tests pass]**.

---

## 7. Owner steps

Do these by hand. Nothing here was run by the build session.

**Step 1. Create the token** (opens a browser; uses the subscription):

```bash
claude setup-token
```

**Step 2. Store it in the Keychain** (paste the token when prompted):

```bash
security add-generic-password -a "$USER" -s afs-iso-oauth -w
```

The harness, in the shell that runs the study, loads it with:

```bash
export CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -a "$USER" -s afs-iso-oauth -w)"
```

**Step 3. Smoke test** (one short agent prompt; checks the token, the transcript shape and the files written). Build the image first if needed:

```bash
docker build -t afs-iso-agent:2.1.323 -f cli/scripts/isolation/Dockerfile.agent cli/scripts/isolation
```

```bash
docker run --name afs_iso_smoke -e CLAUDE_CODE_OAUTH_TOKEN afs-iso-agent:2.1.323 claude -p "Reply with the single word: ok" --output-format stream-json --verbose --strict-mcp-config --setting-sources user > smoke.jsonl; echo "exit $?"
```

```bash
docker cp afs_iso_smoke:/home/node/.claude-config ./smoke-config && docker rm afs_iso_smoke && find smoke-config -type f | sort
```

Pass: exit 0, the last line of `smoke.jsonl` is a `result` event with `"is_error":false`. Send `smoke.jsonl` (check it for the token first: `grep -c sk-ant smoke.jsonl` must print 0) and the file list; they fix the transcript parser and the configuration allowlist.

**Step 3b. Does 2.1.323 accept `--max-turns`?**

```bash
docker run --rm -e CLAUDE_CODE_OAUTH_TOKEN afs-iso-agent:2.1.323 claude -p "Reply with the single word: ok" --output-format json --max-turns 1; echo "exit $?"
```

An "unknown option" error means no response cap in the CLI (section 2.5).

**Step 4. Stop the host database during study sessions.** Containers reach it through Docker Desktop's gateway (section 4.1), and `preflight` refuses to start while it answers:

```bash
brew services stop postgresql@14
```

Start it again after the session with `brew services start postgresql@14`. Changing `trust` to a password rule is not enough: the port would still answer. Also stop any other service listening on the Mac's localhost during sessions: containers can reach them all (section 8).

**Step 5. Before the freeze** (all done): the account key names in `scrubSavedConfig` were checked against the smoke test's saved folder (section 7.1); the database image is pinned by digest (section 4.2); `/tmp` stays off the path allowlist. Paths outside the workspace are reported and never void an attempt, so listing `/tmp` costs nothing and hides nothing.

### 7.1 Smoke test result (2026-12-21)

Run by the owner with a token from `claude setup-token`, CLI 2.1.323, image `afs-iso-agent:2.1.323`.

- **Authentication works in the container.** Exit 0; the last event is a `result` with `is_error: false`. The `init` event reports `apiKeySource: none`.
- **Cost is reported on a subscription.** The `result` event carries `total_cost_usd` and a `modelUsage` entry per model, as the harness expects.
- **No `--model` means the CLI's default model**, which was not the study's model. The harness always passes `--model`, and the void rule checks every invocation.
- **One event type the design did not list:** `rate_limit_event`, with the account's usage window and its use so far. The parser ignores unknown types. It is useful for pacing sessions.
- **A bad token** ends as a `result` event with `is_error: true`, status 401, cost 0 and the text `API Error: 401 Invalid bearer token`. The void rules match it as a service error, so it is a void and not a non-pass.
- **`--max-turns` is accepted** (step 3b printed no "unknown option" error).
- **Files written to the configuration folder** by a one-prompt run: `.claude.json`, `backups/.claude.json.backup.*`, `projects/-workspace/<session>.jsonl`, `policy-limits.json` with `.signature.json` and `.stamp.json`, `remote-settings.json` (content `{}`) with `.synced-at`, and `plugins/store/cc-plugin-agents-md_builtin-*.json`. The allowlist now covers all of them. A run that uses tools may write more; the shakedown settles that.
- **Account data in the saved folder:** `.claude.json` held `userID` and `machineID` and no `oauthAccount`; `policy-limits.json.stamp.json` holds a hash that identifies the account. `scrubSavedConfig` now removes all three.

Not yet checked: that `remote-settings.json` stays `{}`. Settings pushed from the account would reach the agent, so the shakedown should confirm it per attempt.

### 7.2 Shakedown findings (2026-12-21)

Nine attempts on Drizzle ORM, CLI 2.1.323.

- **The prompt goes in on stdin, not on the command line.** Every prompt names `npm run dev`. With the prompt on the command line, an agent that ran `pgrep -f "npm run dev"` to stop its own dev server also matched and killed its own CLI process (exit 143, no result). One of the nine attempts ended that way. The void rules class it as `invocation_fault`. An agent can still stop its own CLI by name (`pkill claude`); that stays a void.
- **Configuration folder.** Attempts that use tools wrote one file beyond the smoke test's list, `.last-cleanup`, now allowed. The set of files was the same in every attempt.
- **`remote-settings.json` was `{}`** in every attempt.
- **Silence rule.** While a tool runs, the CLI writes a `tool_progress` event about every 30 seconds, so a long command does not look like silence. The longest gap between transcript lines was about 30 seconds in every attempt. A gap over 5 minutes would therefore mean the CLI itself stalled.
- **A resumed invocation reports the running total of its session**, for cost and for tokens. Checked by the owner with `cli/scripts/isolation/resume-cost-check.sh`: the first call reported $0.0541 and 601 output tokens; the second, a one-word reply in the same session, reported $0.0623 and 605. The harness subtracts the earlier total (`toOwnUsage`). No shakedown attempt had a recovery cycle, so none of their costs is affected. The v1.0 runs are not affected either: in their logs a later step of the same session often reports a lower cost than the step before it (23 of 46 steps), which a running total cannot do.
- **Forcing a recovery cycle.** `cli/scripts/isolation/recovery-check/` is a test suite that asks for two response headers the prompt never mentions, one after the other. An attempt run with it as `--tests-dir` needs two recovery cycles, so the resume path and the cost subtraction can be checked with the real agent. Its result is never part of the study.

---

## 8. What is NOT prevented

- **The network is open.** The agent can reach any address on the internet, including package registries, documentation, search, and GitHub. Only requests that contain this repository's address void (section 6); section 6 lists what still gets through.
- **Packages can print text the agent reads.** Install scripts and tool output go into the transcript.
- **The host's localhost services are reachable from every container** through Docker Desktop's gateway (`192.168.65.254`, `host.docker.internal`). `--add-host host.docker.internal:127.0.0.1` does not block this; the name still resolved to the host over IPv6 in the proof **[verified]**. Owner step 4 covers PostgreSQL; anything else listening on the Mac is exposed during a session. A full block would need a firewall inside Docker Desktop's VM or an internal network with a proxy; not built.
- **The agent can read its own token** from its environment and could print it. It would then be in the transcript. `findCredentials` scans for token-shaped strings before publication (DESIGN section 12). Whether the CLI hides the variable from Bash child processes: **[unverified]**.
- **The agent can read its database password** in the workspace's environment file. That is intended; the role reaches only its own database.
- **Database and role names are visible** in the catalog; they are neutral, and contents are not readable.
- **Paths outside the workspace are not blocked or voided**, only reported, and the Bash part of the report is a heuristic (section 6). In the container there is nothing outside the workspace to read.
- **The agent can read the CLI's own files** in the global `node_modules` and anything in the image. The image holds no study files.
- **Model-side knowledge.** The model may already know v1.0's public repository from training. Isolation cannot change that.
- **Timing and load** on the model service are outside the container (DESIGN section 6 handles them with sentinels).

## 9. What in DESIGN section 7 cannot be achieved as written

- "A database role that can reach nothing else": achieved only on the dedicated server (section 4.2), and only while the host server is stopped during sessions (owner step 4; `preflight` checks it). On the host server as configured today, no role is contained (section 4.1).
- "Checks that void an attempt... reading or writing a path outside its workspace": changed. Such paths are reported, not voided (section 6). The design document still states the old rule and needs the same change.
- "The transcript contains this repository's address": narrowed to the agent's own requests; mentions in received text are reported, not voided (section 6).
- DESIGN section 8's response cap depends on `--max-turns`, which is not in `claude --help` for 2.1.323 (section 2.5).
