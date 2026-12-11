# Agent Fluency Score v2 — Design Spec

Status: **draft for approval**. Once approved, this replaces `BENCHMARK_PROTOCOL.md` (v0.1) as the governing document. No harness or task work starts before approval.

Items marked **[verify]** depend on a fact that has not been checked yet. They are checked in Phase 2 and this document is updated.

---

## 1. Why v2

v1.0 was an exploratory pilot. A review of its run data found that the measure is not sound enough to publish:

| Finding in v1.0 | Evidence |
|---|---|
| Most scored failures are not caused by the tool | ORM task 3 failed first attempt in 9 of 11 runs, across all four ORMs, always with exactly one correction. Two more ORM failures are 10-minute timeouts with $0 cost. Only 7 of 18 ORM first-attempt failures could be tool friction. |
| Some tasks score nothing | Auth tasks 2–4 changed zero lines and passed in all 6 Auth0 and Clerk runs. |
| Tests check things the prompt never states | Auth task 1 failed in 7 of 10 runs, mostly on a sign-up page path the prompt does not name. |
| The agent was not isolated | Runs used the operator's personal agent configuration, inside the repo, with the tests and other tools' solutions two folders up. |
| Runs cannot be reproduced | Model, agent version and tool versions were not pinned or recorded. |
| No evidence trail | Full transcripts were not saved. Cycle logs exist only for each tool's last run. |
| No headroom | Pass rate is near 100% on 5 chained tasks per tool. |

One v1.0 signal is strong enough to keep as a hypothesis: TypeORM took about twice the turns, time and cost of the other three ORMs.

## 2. Claim and audience

**Audience:** developers choosing between tools in the same category.

**Claim the benchmark makes:**

> With agent A (a named model and agent version) on framework F, tool X needs this much agent effort and fails this often on common tasks, compared with its peers. Here is why it failed when it did.

**Claims the benchmark does not make:**

- That a tool is better or worse for humans.
- That results hold for other agents, models, frameworks or languages, unless those were run.
- Anything about code quality, runtime performance or security of the result.
- Why a tool is easier (training data, API design, error messages). The benchmark measures the combined effect.

## 3. Scope of the first v2 round

- **Category:** ORM only. Auth is parked until the method is proven (see §16).
- **Tools:** Prisma, Drizzle, Kysely, TypeORM, Sequelize, MikroORM. Six tools give enough spread to test whether the benchmark separates tools at all.
- **Framework:** the latest stable Next.js (App Router) at round freeze, TypeScript, PostgreSQL.
- **Agent:** Claude Code 2.1.323 with `claude-opus-5-5` (primary). `claude-sonnet-5-5` as the second configuration (§10).

## 4. Unit of measurement

An **attempt** is one (tool, task, repetition).

- Each attempt runs in a fresh container, from a fixed starting state, in a fresh agent session.
- Attempts are independent. Nothing carries over between tasks. A failure in one task cannot affect another.
- This replaces v1.0's five chained tasks in one session.

## 5. Metrics

The primary metrics are fixed here, before any v2 data exists.

### Primary

1. **Unaided success rate.** Share of attempts where the build and all tests pass after the agent's first response, with nothing forwarded back.
2. **Effort.** Agent turns and output tokens used in the unaided phase. Both come from the model, so they do not depend on network speed or time of day.

Effort is reported as a ratio. For each task, a tool's median effort is divided by the median across all tools on that task. A tool's effort score is the geometric mean of its ratios across tasks. A score of 1.5 means "half again as much agent work as the typical tool".

### Secondary

- **Recovery.** If the unaided attempt fails, the exact build or test output is forwarded, up to 3 times. Report the share recovered and the cycles needed.
- **In-session friction.** Count of failed commands inside the session (failed builds, type checks, migrations, installs), read from the transcript. This captures friction the agent fixed on its own.
- **API-equivalent cost** and **wall time.** Reported as context. Wall time depends on service load and is never used to rank tools.
- **Failure cause** (§9).

### Dropped from v1.0

- Outcome bands (Fluent, Functional, Friction, Failure). The thresholds were arbitrary. v2 reports intervals instead.
- "Hallucinations" and "Documentation dependency" as hand-filled fields. Replaced by failure causes tagged from transcripts.

## 6. Tasks

### Rules

1. **Day-one work.** Each task is something a developer commonly asks for with an ORM.
2. **Independent.** Each task starts from the same per-tool checkpoint (rule 6) and stands alone.
3. **Stated contracts.** The prompt states every route, parameter, status code and response shape that the tests check. If a test checks it, the prompt says it.
4. **Zero coaching.** The prompt never says how to use the tool: no API names, no file layout, no snippets, no known pitfalls. Only the tool name changes between tools.
5. **Tool-neutral.** A task must be reasonable for every tool in the category. If one tool lacks the feature, the task is redesigned or dropped for all.
6. **Checkpoint.** Each tool has one reference app: the starter app with that ORM fully wired in (schema, seed, queries, API routes). All tasks except "setup" start from it. "Setup" starts from the ORM-free starter with mock data.

### Task list (first round, about 12)

| # | Task | What it exercises |
|---|---|---|
| 1 | Set up the ORM in the mock-data starter | Install, config, schema, seed, first queries |
| 2 | Add a column with a migration and backfill | Schema change workflow |
| 3 | Add a new related table and endpoint | Relations, foreign keys |
| 4 | Filtering, sorting and pagination on a list endpoint | Query building |
| 5 | Move a record between parents in a transaction | Transactions, rollback |
| 6 | Soft delete with archive and restore | Default scoping, nullable timestamps |
| 7 | Upsert endpoint | Conflict handling |
| 8 | Aggregate report endpoint (counts and group-by) | Aggregation |
| 9 | One endpoint that needs raw SQL | Escape hatch |
| 10 | Nested read without N+1 queries | Eager loading; test counts queries |
| 11 | Enum and JSON columns | Column types |
| 12 | Bulk insert with validation and partial failure | Batch operations, error handling |

Final prompts and contracts are written in Phase 3. Tasks may be added, changed or dropped there if they fail the rules above or the test rules below.

## 7. Tests

1. **API and database level only.** Tests call HTTP endpoints and inspect the database. No UI selectors.
2. **One suite per task, shared by all tools.** Tests never branch on the tool name.
3. **Fail on checkpoint.** Every test for a task fails on the starting state, for every tool.
4. **Pass on reference.** Every test passes on a reference solution, for every tool.
5. Rules 3 and 4 are checked automatically in CI for every (tool, task) pair. A task is not used until both hold.
6. Tests are never visible to the agent (§8).

**Reference solutions** exist only to validate tests. They never enter a score. They are written with help from models in the same family as the agent under test, then checked by the CI rule above and by a human. This is stated in the published limitations.

## 8. Isolation and pinning

Each attempt runs in a fresh container:

- A clean agent configuration: no personal settings, memory, plugins, connectors or project instructions.
- The workspace contains only the starting state. The repo, the tests, reference solutions and other tools' results are not mounted.
- Its own PostgreSQL instance, created empty.
- Tests run from outside the container, after the agent finishes.

**Closed book.** Web search and web fetch are disabled for the agent. Package installs from the npm registry are allowed. The agent can read whatever ships inside the installed packages (types, bundled docs), which is part of what a tool offers an agent. An open-book variant, with web access and tool-provided docs servers, is future work.

**Pinned per round and recorded per attempt:**

- Model ID as reported by the agent's own output, and agent CLI version (auto-update off).
- Framework version and Node version (in the container image).
- Tool versions. Checkpoints carry a lockfile. For the setup task, installs resolve as of the round freeze date. **[verify]** that npm's date cutoff setting does this reliably.
- Starting-state commit hash, task version, harness version, date.

**[verify]** how the agent authenticates inside a container on a subscription. If it cannot, the fallback is a clean configuration directory on the host, with the workspace outside the repo, and the limitation is published.

## 9. Evidence and failure causes

- The full transcript of every agent invocation is saved and published.
- Every failed unaided attempt gets one primary cause:

| Cause | Meaning |
|---|---|
| Nonexistent API | The agent used a method, option or import the tool never had |
| Outdated API | The agent used something from an older major version |
| Configuration | Bundler, compiler, environment or tool setup |
| Logic | The tool was used correctly but the query or behaviour is wrong |
| Contract miss | The agent ignored something the prompt stated |
| Task defect | The prompt or test is wrong or unclear. The task is fixed and affected attempts are discarded |
| Infrastructure | Timeout with no agent activity, rate limit, container fault. The attempt is voided |

- A first pass tags causes automatically. Unclear cases are decided by a human. The tagging guide and every tag are published.

## 10. Tool versus agent

A statement like "tool X is harder for agents" needs more than one agent.

- A reduced batch is repeated on a second model.
- If tool rankings agree, the claim is made for "Claude Code agents".
- If they disagree, each result is published only for its own model.
- Other agents (for example Codex) need a harness adapter and are future work.

## 11. Statistics

- **Intervals.** Every published number carries a 95% interval from a bootstrap that resamples tasks and repetitions.
- **Differences.** Two tools are reported as different only if the interval of their difference excludes zero and the difference is larger than the measured noise (§12, check 1). Otherwise they are reported as "not distinguishable".
- **Sample size.** The validation pilot uses 3 repetitions per (tool, task). The final number of repetitions is set from the pilot's variance so that a 25% difference in effort can be detected. It is not guessed in advance.
- **No changes after the fact.** Primary metrics, the task list and the exclusion rules are frozen before the final collection. Any later change is listed in the published report.

## 12. Validation study and pass criteria

Nothing is published until all five checks pass. Results go in `docs/VALIDATION.md` with the supporting run files.

| # | Check | Passes when |
|---|---|---|
| 1 | **Noise.** Run one tool twice as if it were two tools | The two batches are "not distinguishable" on both primary metrics. Their gap sets the noise floor |
| 2 | **Known groups.** TypeORM against Drizzle | TypeORM shows higher effort, beyond the noise floor |
| 3 | **Control.** A deliberately hard case: an obscure ORM, or a major version released after the model's training data | It scores worse than the mainstream tools |
| 4 | **Artifacts.** Read every failed transcript in the pilot | No task fails for the same non-tool reason across tools. No "task defect" causes remain |
| 5 | **Headroom.** Look at the spread | Unaided success is not at 100% for every tool, or effort ratios differ beyond noise for at least two tools |

If check 5 fails, the tasks are too easy for this model and need redesign before the benchmark can say anything.

## 13. Budgets, timeouts and voided attempts

- **Budget.** Each agent invocation has a turn cap (150 turns) as the main limit, and a 20-minute wall-clock cap as a safety net. **[verify]** the turn cap value against pilot data.
- **Budget exceeded.** If the agent was active when it hit a cap, the attempt is a failure with cause decided from the transcript.
- **Infrastructure.** If the transcript shows no agent activity before the cap, or a rate-limit or service error, the attempt is voided and re-run. After two voids the pair is flagged and reported, not scored.
- Voided attempts are kept and listed. They are never silently dropped.
- **Environment.** No other agent sessions on the same account during a batch. A pre-flight script enforces what it can and aborts otherwise.

## 14. Publishing and freshness

Each round publishes:

- Results with intervals, and failure causes per tool.
- All run logs and transcripts.
- This spec, the validation report, and exact re-run instructions.
- The round's pins: date, model, agent version, framework and tool versions.

Results are dated. A round is re-run when the pinned model is replaced or a tool ships a major version. Old rounds stay available so changes over time are visible.

Before a round is published, each tool's maintainers get that tool's failure list and a short window to point out task defects.

## 15. Known limitations (to be published with results)

- One framework and one language.
- One agent product, two models.
- Closed book. Real use often includes web access and docs servers.
- Tasks are small and well specified. Large, vague tasks may behave differently.
- Reference solutions were written with help from the same model family.
- Training data is part of what is measured. A tool the model knows well scores better.
- Results age. They describe one model and one set of tool versions on one date.

## 16. Later work, in order

1. Open-book variant.
2. Auth category, starting with self-hostable tools that need no outside account.
3. Other agents.
4. Other frameworks.
