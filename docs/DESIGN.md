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
- **Mode:** open book is primary; closed book is run as a comparison (§8).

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

Effort is reported two ways:

- **Absolute:** median turns and median output tokens per task. These can be compared across rounds.
- **Ratio:** for each task, a tool's median effort divided by the median across all tools in the round on that task. A tool's effort score is the geometric mean of its ratios across tasks. A score of 1.5 means "half again as much agent work as the typical tool". The ratio depends on which tools are in the round, so it is only compared within a round.

Both primary metrics are reported per starting state (§6) as well as overall.

### Secondary

- **Docs reliance.** The gap between a tool's open-book and closed-book results (§8), plus the number of web searches and fetches in open-book attempts. A large gap means the agent needs current docs to use the tool.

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
2. **Independent.** Each task starts from a fixed starting state (rule 6) and stands alone.
3. **Stated contracts.** The prompt states every route, parameter, status code and response shape that the tests check. If a test checks it, the prompt says it.
4. **Zero coaching.** The prompt never says how to use the tool: no API names, no file layout, no snippets, no known pitfalls. Only the tool name changes between tools.
5. **Tool-neutral.** A task must be reasonable for every tool in the category. If one tool lacks the feature, the task is redesigned or dropped for all.
6. **Three starting states.** In v1.0 most of the difference between tools showed up when the agent had to set the tool up itself. If every task starts from an app where the ORM is already wired in, the agent can copy the patterns it sees and tools may look the same. So tasks are spread over three starting states:
   - **Cold:** the starter app with mock data and no ORM. The agent must install, configure and model everything the task needs.
   - **Thin:** the ORM is installed and connected, with one table and one endpoint wired. There is little to copy. The agent must write new schema, relations and queries itself.
   - **Full:** the ORM is fully wired across the app (schema, seed, queries, API routes). This is work in a mature codebase.

### Task list (first round, about 12)

| # | Start | Task | What it exercises |
|---|---|---|---|
| 1 | Cold | Set up the ORM and replace the mock data | Install, config, schema, seed, first queries |
| 2 | Cold | Connect the ORM to an existing database and expose one table | Introspection or hand-mapping of an existing schema |
| 3 | Thin | Add related tables and an endpoint that joins them | Relations, foreign keys |
| 4 | Thin | Add a column with a migration and backfill | Schema change workflow |
| 5 | Thin | Filtering, sorting and pagination on a list endpoint | Query building |
| 6 | Thin | Move a record between parents in a transaction | Transactions, rollback |
| 7 | Thin | Upsert endpoint | Conflict handling |
| 8 | Thin | Enum and JSON columns | Column types |
| 9 | Thin | One endpoint that needs raw SQL | Escape hatch |
| 10 | Full | Soft delete with archive and restore across existing queries | Default scoping, changing existing code |
| 11 | Full | Nested read without N+1 queries | Eager loading; test counts queries |
| 12 | Full | Aggregate report endpoint (counts and group-by) | Aggregation |

Final prompts and contracts are written in Phase 3. Tasks may be added, changed or dropped there if they fail the rules above or the test rules below.

### Build a slice first

The full suite needs about 72 reference solutions. Before building it, build a slice: one cold, one thin and one full task, for all six tools. Run the headroom check (§12, check 5) on the slice. If tools do not separate on the slice, the task design is changed before more is built.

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

**Open book is the primary mode.** Developers use agents that can search the web and read docs, so that is what the headline results measure. The agent's built-in web search and web fetch are enabled. No extra docs servers or plugins are installed; a tool-configured variant is future work. Every URL the agent fetches is recorded from the transcript, because docs change and open-book results describe the docs as they were on the run date.

**Closed book is the comparison mode.** Web search and web fetch are disabled. A reduced batch is run this way. It shows how much of a tool's result rests on what the model already knows.

In both modes, package installs from the npm registry are allowed, and the agent can read whatever ships inside the installed packages (types, bundled docs). That is part of what a tool offers an agent.

**Pinned per round and recorded per attempt:**

- Model ID as reported by the agent's own output, and agent CLI version (auto-update off).
- Framework version and Node version (in the container image).
- Tool versions. Thin and full starting states carry a lockfile. For cold tasks, installs resolve as of the round freeze date. **[verify]** that npm's date cutoff setting does this reliably.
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
- If tool rankings agree, the claim is made for "Claude Code agents", and no wider.
- If they disagree, each result is published only for its own model.
- Both models are from one vendor and one agent product. This is a weak test. No claim about "AI coding agents" in general is made until another vendor's agent (for example Codex) has been run through a harness adapter. That is future work.

## 11. Statistics

- **Intervals.** Every published number carries a 95% interval from a bootstrap that resamples tasks and repetitions.
- **Differences.** Two tools are reported as different only if the interval of their difference excludes zero and the difference is larger than the measured noise (§12, check 1). Otherwise they are reported as "not distinguishable".
- **Sample size.** The validation pilot uses 3 repetitions per (tool, task). The final number of repetitions is then set from the pilot's variance and the measured noise floor. The target is the smallest effort difference worth telling a developer about; the working figure is a ratio of 1.25, to be confirmed or changed in `docs/VALIDATION.md` once the noise floor is known. If that target is not affordable, the round publishes wider intervals and says so. It does not publish differences it cannot support.
- **No changes after the fact.** Primary metrics, the task list and the exclusion rules are frozen before the final collection. Any later change is listed in the published report.

## 12. Validation study and pass criteria

Nothing is published until checks 1, 3, 4 and 5 pass. Results go in `docs/VALIDATION.md` with the supporting run files.

| # | Check | Passes when |
|---|---|---|
| 1 | **Noise.** Run one tool twice as if it were two tools | The two batches are "not distinguishable" on both primary metrics. Their gap sets the noise floor |
| 2 | **Prior result.** TypeORM against Drizzle | Not pass or fail. See below |
| 3 | **Control.** A case built to be harder (see below) | It scores worse than the same tool without the handicap, beyond the noise floor |
| 4 | **Artifacts.** Read every failed transcript in the pilot | No task fails for the same non-tool reason across tools. No "task defect" causes remain |
| 5 | **Headroom.** Look at the spread | At least two tools differ beyond the noise floor on a primary metric |

**Check 2 is a prediction, not a gate.** v1.0 found TypeORM needed about twice the effort of Drizzle, on an unrecorded model in March 2026. If v2 shows the same, that supports both results. If it does not, the transcripts are read to find out why. Either the newer model has closed the gap, which is a finding to publish, or the v2 tasks hide the friction, which is a defect to fix. The outcome is reported either way.

**Check 3, the control.** The benchmark must be able to detect friction that is known to exist. The control is built in this order of preference:

1. A tool with a major release after the model's training cutoff that changed its API. Run it closed book. The agent cannot know the new API, so effort or failures should rise against the open-book result, with "outdated API" as a common cause.
2. If no tool in the round has such a release, add a little-known ORM with few public examples and compare it with the mainstream tools.

Which control is used, and why, is recorded in `docs/VALIDATION.md` before it is run.

**If check 5 fails,** the tasks are too easy for this model and need redesign before the benchmark can say anything. The slice in §6 runs this check early, on three tasks, so the answer comes before the full suite is built.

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
- One agent product and two models from one vendor.
- Open-book results depend on the state of each tool's docs and of web search on the run date. They cannot be reproduced exactly later.
- No tool-specific docs servers or plugins were installed. Tools that offer one may do better in real use.
- Tasks are small and well specified. Large, vague tasks may behave differently.
- Reference solutions were written with help from the same model family.
- Training data is part of what is measured. A tool the model knows well scores better.
- Results age. They describe one model and one set of tool versions on one date.

## 16. Later work, in order

1. Tool-configured variant: each tool's own docs server or agent plugin installed.
2. Auth category, starting with self-hostable tools that need no outside account.
3. Other agents.
4. Other frameworks.
