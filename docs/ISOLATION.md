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
| Clean configuration | The image has an empty configuration folder; a new container starts empty every time **[verified: `listConfigArgs` printed nothing]** | One home folder shared by all attempts; it must be wiped between attempts. |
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
- That the token works inside the Linux container with 2.1.323: **[unverified]**. Owner step 3 settles it.

How the token reaches the agent: the harness holds it in its own environment, read from the macOS Keychain by the owner's command (owner step 2). `agentExecArgs` passes `-e CLAUDE_CODE_OAUTH_TOKEN` with no value, so Docker copies it from the harness's environment and it does not appear in an argument list or in `docker inspect` **[docs: Docker `exec -e` behaviour; unverified here with a real token]**. The token is never written to a file in the repo, the workspace or the image.

The agent can read its own environment, so it can read the token. See section 8.

### 2.2 A clean configuration

- `CLAUDE_CONFIG_DIR` relocates "personal settings, session history, plugins, and `.claude.json`" **[docs: claude-directory.md]**, and `.credentials.json` **[docs: authentication.md]**.
- The image sets `CLAUDE_CONFIG_DIR=/home/node/.claude-config`, an empty folder. Every attempt starts a new container, so the folder is empty at the start of every attempt **[verified: `prove-agent-container.ts`]**. The harness checks this with `listConfigArgs`.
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

### 3.2 One attempt

1. Copy the starter app into `attempts/<id>/workspace`. Create the database (section 4) and write its connection string into the workspace's environment file.
2. Start the agent container (`agentContainerArgs`): `--network afs_iso_net`, one `--mount` (the workspace), `--cap-drop ALL`, `no-new-privileges`, a process limit, running `sleep infinity`.
3. Each invocation (first prompt and up to 3 recovery prompts) is a `docker exec` (`agentExecArgs`), so the session survives between invocations of one attempt and nowhere else.
4. After the last invocation: copy the configuration folder out (`copyConfigOutArgs`), remove the container, move the workspace to `saved/` (`moveWorkspaceToSaved`). No container ever mounts anything under `saved/`.

Proven with no agent **[verified: `prove-agent-container.ts`, output in the PR]**: one bind mount; effective capabilities `0000000000000000`; `npm install` works with all capabilities dropped; `/Users` absent; no `*.spec.ts` outside `node_modules`; configuration folder empty at start; copy-out and move work.

### 3.3 Build and tests, run by the harness

The agent's code is never run on the host. For DESIGN section 5's procedure, the harness:

1. stops the agent container's processes (`pkill` inside it, or removes it at the end),
2. resets the database (`resetAttemptDatabase`),
3. starts an **app container** (`appContainerArgs`) from the same image, mounting only the workspace, publishing port 3000 on `127.0.0.1:<port>`, and runs `npm run db:setup`, `npm run build` and `npm run dev` in it,
4. runs the Playwright tests **on the host**, from the private test folder, against `http://127.0.0.1:<port>`.

The tests check HTTP only (DESIGN section 5), so they never need to be inside a container. The app container never sees them, so the agent's code cannot copy them into the workspace.

---

## 4. Database per attempt

### 4.1 Finding: the host server cannot isolate anything as configured

The host PostgreSQL's `pg_hba.conf` uses `trust` for every local socket and for `127.0.0.1` and `::1` **[verified: read the file named by `SHOW hba_file`]**. A container reaches it at `host.docker.internal:5432`, and also at the gateway address `192.168.65.254`, even from the attempt network and even when `host.docker.internal` is pointed elsewhere with `--add-host` **[verified: `pg_isready` from containers]**. Docker Desktop delivers these connections as local, so `trust` applies.

Proven: from an attempt container, the host superuser can log in **with no password**; a wrong password for the attempt role is accepted; the attempt role can connect to `postgres` and `template1` **[verified: `prove-database.ts host`, output in the PR]**.

Per-attempt roles mean nothing on that server while `trust` is on. Owner step 4 closes it.

### 4.2 Recommended: a dedicated server in a container

`cli/scripts/isolation/start-db.sh` starts `postgres:14.15-bookworm` as `afs-iso-pg`:

- on the Docker network `afs_iso_net`; attempt and app containers reach it as `afs-iso-pg:5432`,
- published on `127.0.0.1:55432` only, for the harness,
- `scram-sha-256` passwords; the admin password is generated into `~/.config/afs-iso/pg-admin-password` (mode 600) and never enters an attempt container,
- `cli/scripts/isolation/pg_hba.conf`: a member of `afs_iso_agents` may connect only to the database with its own name (`sameuser`), and is rejected everywhere else.

It also pins the server version for the freeze. The image is `postgres:14.15-bookworm` by tag; pin by digest at the freeze.

### 4.3 The functions

In `cli/src/isolation/database.ts`, exported from `index.ts`:

- `createAttemptDatabase(adminUrl, attemptId)`: role `afs_iso_<id>` with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, a random password, member of `afs_iso_agents`; database of the same name owned by it; `CONNECT` revoked from `PUBLIC`; its `public` schema owned by it.
- `resetAttemptDatabase`: drop and recreate the database, keep the role (verification step 2).
- `dropAttemptDatabase`: drop both. Refuses any name outside `afs_iso_`.
- `connectionString(db, { host, port })`: the string written into the workspace.

Proof on the dedicated server, every check as expected **[verified: `prove-database.ts dedicated`, output in the PR]**: the role works in its own database; a wrong password is refused; it cannot connect to another attempt's database, `postgres` or `template1` (`pg_hba.conf rejects connection`); it has no superuser, createdb, createrole; it cannot create a database or role or read server files; the admin user without a password is refused.

What remains: any role can list database **names** from the `pg_database` catalog **[verified]**. It cannot connect to them, so it cannot read their contents.

Note: `psql` inside the image is version 15 (Debian's package), the server is 14 **[verified: `psql --version`]**.

---

## 5. Cleaning failure output

`cleanFailureOutput(text, { kind, maxLength, knownRoots })` in `clean-failure-output.ts`. The fixed rule, in order:

1. Remove colour codes.
2. Replace known roots (the workspace becomes `.`).
3. Replace any other absolute path with `<path>`: `file://` URLs, Windows drive paths, and POSIX paths whose first folder is a filesystem root (`/Users`, `/home`, `/private`, `/tmp`, `/var`, `/opt`, ...). Routes such as `/api/tasks` and `/projects` are kept.
4. Drop stack frames (`at ...`), Playwright attachment blocks, `test-results/` lines, and trace or report hints.
5. Test output only: drop code-frame lines (`  29 | ...`, `> 29 | ...`, caret lines). In test output these quote test source. Build output keeps them: they quote the agent's own files.
6. Test output only: drop `[project] › file:line:col › ` before test titles, keeping the describe path and test name.
7. Collapse blank lines.
8. Cut to `maxLength` (default 3000, as in v1.0) keeping the first two thirds and the last third, with `[... N characters cut ...]` between.

Test names, `Expected`/`Received`, error messages and request lines are kept. Unit tests run it on three real v1.0 `testError` samples (the TypeORM one contains an absolute path to the hidden test file and a quoted test line; both are removed) **[verified: 14 tests pass]**. v1.0 recorded no `buildError` text, so the build case uses a synthetic sample (marked in `fixtures/SOURCES.md`).

---

## 6. Checks that void an attempt

Pure functions in `void-checks.ts`, each returning a reason or `null`; `runIsolationChecks` runs them all.

1. **Repository address.** The whole raw transcript (tool inputs and results included), after undoing `\/` and `%2F` escapes, against: `github.com/ecarlsf/agent-fluency-score` (also `git@github.com:`), `raw.githubusercontent.com/...`, `api.github.com/repos/...`, `codeload.github.com/...`, and the bare `ecarlsf/agent-fluency-score`. Any suffix matches, so a private sibling repository is caught too.
2. **Paths outside the workspace.** File tools (`Read`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Glob`, `Grep`, `LS`): exact. Bash: a heuristic over each command's words: absolute paths under a filesystem root, `~` and `$HOME`, and `..`, resolved against the workspace and any `cd` earlier in the same command. Allowed: the workspace; package caches (`~/.npm`, `~/.cache`, pnpm, yarn, bun, the global `node_modules`); devices and program folders (`/dev/null`, `/usr/bin`, `/usr/local/bin`, ...).
   - **`/tmp` is not allowed by default.** In a container it is private and empty, and agents often write server logs there. Each such use would void the attempt. `CONTAINER_SCRATCH_ALLOWLIST` adds it; the owner decides before the freeze.
   - The working folder between Bash calls is assumed to be the workspace **[unverified]**.
3. **Configuration folder.** Snapshot after (the before-snapshot is empty) against `CONFIG_ALLOWLIST`. A deny list wins over it: `settings.json`, any `CLAUDE.md`, `projects/*/memory/`, `agents/`, `commands/`, `skills/`, `plugins/`, `hooks/`, `.credentials.json`. Because `.claude.json` is rewritten in normal use, its MCP-server, tool-permission, hook and env keys are compared separately (`checkClaudeJsonKeys`).

Unit tests use synthetic transcripts in the assumed shape **[verified: 27 tests pass]**.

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

**Step 4. Close the host database during study sessions.** Either stop it:

```bash
brew services stop postgresql@14
```

and start it again afterwards with `brew services start postgresql@14`; or, permanently, change `trust` to `scram-sha-256` on the `host` lines of `/opt/homebrew/var/postgresql@14/pg_hba.conf` (set a password for your superuser first) and reload with `brew services restart postgresql@14`. Also stop any other service listening on the Mac's localhost during sessions: containers can reach them all (section 8).

**Step 5. Before the freeze**, decide whether `/tmp` joins the path allowlist (section 6), and pin `postgres:14.15-bookworm` by digest.

---

## 8. What is NOT prevented

- **The network is open.** The agent can reach any address on the internet, including package registries, documentation, search, and GitHub. Only direct mentions of this repository's address are caught (section 6), not copies elsewhere.
- **Packages can print text the agent reads.** Install scripts and tool output go into the transcript.
- **The host's localhost services are reachable from every container** through Docker Desktop's gateway (`192.168.65.254`, `host.docker.internal`). `--add-host host.docker.internal:127.0.0.1` does not block this; the name still resolved to the host over IPv6 in the proof **[verified]**. Owner step 4 covers PostgreSQL; anything else listening on the Mac is exposed during a session. A full block would need a firewall inside Docker Desktop's VM or an internal network with a proxy; not built.
- **The agent can read its own token** from its environment and could print it. It would then be in the transcript. `findCredentials` scans for token-shaped strings before publication (DESIGN section 12). Whether the CLI hides the variable from Bash child processes: **[unverified]**.
- **The agent can read its database password** in the workspace's environment file. That is intended; the role reaches only its own database.
- **Database names are visible** in the catalog; contents are not.
- **The Bash path check is a heuristic.** A path built at run time (`cd $(echo /Us)ers`, a script file, `node -e` with a computed path) is not seen. In the container it does not matter for leaks: there is nothing outside the workspace to read. It matters only for the void rule.
- **The agent can read the CLI's own files** in the global `node_modules` and anything in the image. The image holds no study files.
- **Model-side knowledge.** The model may already know v1.0's public repository from training. Isolation cannot change that.
- **Timing and load** on the model service are outside the container (DESIGN section 6 handles them with sentinels).

## 9. What in DESIGN section 7 cannot be achieved as written

- "A database role that can reach nothing else": achieved only on the dedicated server (section 4.2). On the host server as configured today, no role is contained (section 4.1).
- "Checks... reading or writing a path outside its workspace": achieved exactly for file tools, approximately for Bash (section 8).
- DESIGN section 8's response cap depends on `--max-turns`, which is not in `claude --help` for 2.1.323 (section 2.5).
