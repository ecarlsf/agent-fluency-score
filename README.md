# Agent Fluency Score

An automated benchmark measuring how much friction frameworks introduce when used with AI coding agents, tested across 8 tools in two categories. Not "how good is the agent" — **how agent-friendly is the tool.**

> **v1.0 is an exploratory pilot.** The March 2026 runs showed the method can work, but they also showed flaws (see [Known issues in v1.0](#known-issues-in-v10)). A v2 rebuild is planned. The plan is in [issue #13](https://github.com/ecarlsf/agent-fluency-score/issues/13). Treat the numbers below as a snapshot, not a ranking.

## Results — ORM Category (v1.0 snapshot)

Each tool was tested 2–3 times with identical prompts, a fresh starter app, and a fresh agent session per run.

| Tool | Runs | Mean First-Attempt Rate | Mean Avg Cycles | Mean Wall Time | Wall Time Range |
|------|:----:|:-----------------------:|:---------------:|:--------------:|:---------------:|
| Drizzle | 3 | 80% (4.0/5) | 0.20 | 16.0m | 14.5–17.7m |
| Kysely | 3 | 67% (3.3/5) | 0.27 | 15.6m | 11.7–19.8m |
| Prisma | 3 | 67% (3.3/5) | 0.33 | 14.9m | 11.9–17.4m |
| TypeORM | 2 | 50% (2.5/5) | 0.50 | 33.1m | 31.5–34.6m |

![ORM Wall Time per Run](docs/orm-wall-time.svg)

Drizzle completed 80% of tasks on the first attempt across all three runs. TypeORM required twice the wall time and more correction cycles to reach the same outcomes. Kysely and Prisma landed in the middle with similar time profiles but meaningful run-to-run variance.

Two ORM runs are recorded as failed but are not tool failures. Prisma run 3 task 1 and Kysely run 2 task 1 each hit the 10-minute agent timeout (`spawnSync claude ETIMEDOUT`, exit 143, $0 cost, 0 turns). They understate cost and wall time for those runs. TypeORM has 2 runs (1 and 3). There is no run 2 file. With so few runs, the gaps between tools are small next to the run-to-run spread.

Source: table from `runs/v1.0/AGGREGATE.md` (ORM Tools). Percentages are the mean first-attempt count divided by 5.

Full per-tool breakdowns with efficiency metrics and code changes: [ORM Scorecard](runs/v1.0/orm/SCORECARD.md)

## Results — Auth Category (Preliminary)

Auth0, Clerk and PropelAuth were tested 3 times each. NextAuth was tested once. Each run used identical prompts, a fresh starter app, and a fresh agent session. The table shows means across runs.

| Tool | Runs | Mean First-Attempt Rate | Mean Avg Cycles | Mean Wall Time |
|------|:----:|:-----------------------:|:---------------:|:--------------:|
| Clerk ⚠️ | 3 | 80% (4.0/5) | 0.60 | 11.4m |
| Auth0 | 3 | 67% (3.3/5) | 0.47 | 15.9m |
| NextAuth | 1 | 60% (3.0/5) | 0.80 | 13.3m |
| PropelAuth | 3 | 47% (2.3/5) | 0.80 | 21.3m |

> **⚠️ Auth results are preliminary.** All auth runs were made Mar 9–11, 2026. A testing parity issue gave Clerk an advantage (SDK-level test setup). The fix was committed Mar 12 (`eff1f87`). Every auth run predates that fix, and none has been re-collected. Also, auth tasks 2–4 often pass with no code changes. In all 6 Auth0 and Clerk runs they changed zero lines and passed. So most of the spread comes from tasks 1 and 5. Task 1 failed on the first attempt in 7 of 10 auth runs. NextAuth has one run, so it has no spread at all.

Source: table from `runs/v1.0/AGGREGATE.md` (AUTH Tools). Percentages are the mean first-attempt count divided by 5. The task 1 count (7 of 10) and the zero-change tasks come from the `runs/v1.0/auth/*/benchmark-log*.json` files.

Full per-tool breakdowns with efficiency metrics and code changes: [Auth Scorecard](runs/v1.0/auth/SCORECARD.md)

## Known issues in v1.0

These are known problems with the v1.0 runs. They are the reason v1.0 is called a pilot.

- **Model not pinned.** The orchestrator calls `claude -p` with no `--model`, and the run logs store `agentVersion: "latest"`. The name `claude-opus-4-6` appears in the cycle logs (`benchmark-cycles.json`) of the last run for 7 of 8 tools (not Clerk). Earlier runs have no model record. The effort level is not recorded anywhere.
- **False timeouts scored as failures.** Prisma run 3 task 1 and Kysely run 2 task 1 are 10-minute agent timeouts recorded as failed tasks.
- **ORM task 3 looks like a task or test artifact.** It failed on the first attempt in 9 of 11 ORM runs, across all four ORMs, always with exactly 1 correction cycle.
- **Auth free-pass tasks.** Auth tasks 2–4 changed zero lines and passed in all 6 Auth0 and Clerk runs.
- **Auth runs predate the parity fix.** See the warning in the auth section.
- **No isolation.** The agent ran with the operator's own Claude Code configuration and inside the repo tree. Full transcripts were not saved.
- **Tool versions not pinned.** Versions are recorded only in the lockfiles of each tool's last run (`runs/v1.0/<category>/<tool>/package-lock.json`). The run logs do not record them.
- **Closed-book in practice.** Web searches and web fetches are 0 in every run.
- **Hallucination and doc-dependency fields are placeholders.** The runs wrote `0` and `none` as defaults. They were not measured. The scorecards show `n/a` for them.
- **Small samples, near-100% pass rate.** 1–3 runs per tool. Almost every task eventually passed, so first-attempt rate and cycles carry most of the signal.

## What It Measures

Same prompts. Same starter app. Same verification tests. Different tools. The benchmark measures the **outcome** — friction — not the cause. Training data coverage, API design, error message clarity, and configuration complexity all contribute. We don't decompose which factor dominates; we measure the aggregate effect a developer would experience.

A tool scores well when the agent gets it right on the first try. A tool scores poorly when the agent burns through correction cycles, hallucinating APIs that don't exist or chasing opaque error messages.

## How It Works

The orchestrator drives a coding agent programmatically via `claude -p`, using zero-coaching prompts — natural-language instructions with no hints, no docs, no code snippets. For each task:

1. Sends the prompt to the agent
2. Runs `npm run build` to verify compilation
3. Runs Playwright E2E tests to verify functionality
4. On failure: forwards the exact error back to the agent (up to 10 correction cycles)
5. Records first-attempt success, correction cycles, wall time, and all agent metrics

Each tool goes through 5 tasks of escalating complexity (Basic Setup → Core Feature → Integration → Production → Advanced). Multiple independent runs per tool capture variance.

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL running locally
- Claude Code CLI installed and authenticated
- Playwright browsers installed

### Clone and install

```bash
git clone https://github.com/ecarlsf/agent-fluency-score.git
cd agent-fluency-score/cli
npm install
npx playwright install chromium
```

### Configure

```bash
cp ../starter-app/.env.example ../starter-app/.env
```

Edit `starter-app/.env` and set your `DATABASE_URL`. For auth benchmarks, you'll also need provider API keys (Clerk, Auth0, etc.) — these go in `runs/v1.0/auth/<tool>/.env` after setup.

### Run a benchmark

```bash
npx tsx src/index.ts legacy-auto-run -c orm -t prisma --force --runs 3
```

### View results

```bash
npx tsx src/index.ts aggregate
```

## CLI Reference

| Command | Description |
|---------|-------------|
| `attempt -c <category> -t <tool> --task <n> --rep <n> --model <id>` | v2: run one independent attempt in a container (see `docs/HARNESS.md`) |
| `legacy-auto-run -c <category> -t <tool>` | Run a fully automated benchmark (no human intervention) |
| `legacy-run -c <category> -t <tool>` | Run a benchmark interactively |
| `legacy-setup -c <category> -t <tool>` | Prepare a tool directory for benchmarking |
| `legacy-scorecard -c <category>` | Generate comparison scorecard from completed runs |
| `aggregate` | Regenerate the v1.0 aggregate report (`runs/v1.0/AGGREGATE.md`) |
| `list` | List available categories and tools |

**Flags:** `--runs N` runs N independent benchmark runs. `--force` replaces the existing tool directory (preserves `.env`).

## Categories

**Auth** — Clerk, Auth0, PropelAuth, NextAuth
Tasks: Basic Setup → OAuth → Route Protection → Session Management → Organizations

**ORM** — Prisma, Drizzle, Kysely, TypeORM
Tasks: Basic Setup → CRUD Operations → Filtering & Pagination → Transactions → Soft Deletes

## Methodology

Full protocol details are in [BENCHMARK_PROTOCOL.md](BENCHMARK_PROTOCOL.md). Key points:

- **Fresh starter app per run** — each run starts from the same baseline commit
- **Fresh agent session** — no memory or context carried between runs
- **Database reset between runs** — clean state for every benchmark
- **Identical prompts** — only the tool name is substituted
- **Zero-coaching protocol** — no documentation, no hints, no code snippets in prompts
- **Environmental requirement** — no concurrent agent sessions during benchmark runs

## Limitations

- **Single agent:** Claude Code only. Future iterations may add Cursor, Codex, and others.
- **Single environment:** Next.js 14 App Router. Results may differ for other frameworks.
- **Small sample sizes:** 1–3 runs per tool. Enough to show patterns, not statistically rigorous.
- **Training data is part of what's being measured, not a confound.** A tool with better training data representation *is* more agent-friendly — that's the point.
- **Run-to-run variance is significant.** Don't over-interpret small differences between tools with overlapping ranges.

## Contributing

**Add a new tool to an existing category:** Create a test helper in `cli/tests/helpers/`, add the tool name to the category's `tools` array in `cli/src/tasks/`, and run the benchmark.

**Add a new category:** Create a task definition in `cli/src/tasks/`, register it in `cli/src/tasks/index.ts`, add corresponding Playwright test specs in `cli/tests/`, and build a starter app.

Planned work is tracked in [issue #13](https://github.com/ecarlsf/agent-fluency-score/issues/13).

## License

[MIT](LICENSE)
