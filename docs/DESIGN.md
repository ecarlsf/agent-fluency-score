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
| Some tests can pass without checking anything | The ORM status-filter tests loop over the returned list, so an empty list passes. |
| The agent was not isolated | Runs used the operator's personal agent configuration, inside the repo, with the tests and other tools' solutions two folders up. One agent's final message reports "All 16 tests passed", which suggests it ran the hidden tests. This cannot be confirmed without a transcript. |
| Effort was under-recorded | Turns and tokens were read from the summary at the end of each invocation, which sometimes covers only the last step. Example: TypeORM run 1, task 5 records 1 turn and 69 output tokens for $3.95 and 532 seconds. |
| Tasks were chained | All five tasks shared one session, so a long first task made every later task cost more. |
| Runs cannot be reproduced | Model, agent version and tool versions were not pinned or recorded. |
| No evidence trail | Full transcripts were not saved. Cycle logs exist only for each tool's last run. |
| No headroom | Pass rate is near 100% on 5 chained tasks per tool. |

**What v1.0 does show.** TypeORM runs cost about twice as much ($13.79 and $16.03 against $5.04–$11.32) and took about twice the wall time (31.5 and 34.6 minutes against 11.7–19.8). Recorded turns and output tokens were *not* twice as high (131 and 187 turns against 85–165), but those counts are unreliable, as noted above. Chaining may also have inflated TypeORM's later tasks. So v1.0 supports "TypeORM runs cost and took about twice as much, as measured", and does not establish why.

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

- **Category:** ORM only. Auth is parked until the method is proven (see §17).
- **Tools:** Prisma, Drizzle, Kysely, TypeORM, Sequelize, MikroORM. The work is staged (§6): the first slice uses Prisma, Drizzle and TypeORM only.
- **Framework:** the latest stable Next.js (App Router) at round freeze, TypeScript, PostgreSQL.
- **Agent:** Claude Code 2.1.323 with `claude-opus-5-5` (primary). `claude-sonnet-5-5` as the second configuration (§10). Reasoning effort level and the model used for any subagents are pinned too.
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
2. **Effort: total output tokens in the unaided phase.** This is one number per attempt. It counts every token the model produced, including reasoning and any subagents. It comes from the model, so it does not depend on network speed or time of day.

**How effort is measured.**

- It is summed from the full saved transcript, message by message. The end-of-run summary is not used for it.
- The transcript total is checked against the cost the agent reports. If they disagree beyond a set tolerance, the attempt is voided as a measurement fault. **[verify]** the tolerance in Phase 2.
- An attempt that hits its budget (§13) did not finish. Its effort is recorded as "at least the cap". It counts as a failure for success rate and as the cap value for effort.

**How effort is reported.**

- **Absolute:** median output tokens per task. This can be compared across rounds.
- **Ratio:** for each task, a tool's median effort divided by the median across all tools in the round on that task. A tool's effort score is the geometric mean of its ratios across tasks. A score of 1.5 means "half again as much agent work as the typical tool". The ratio depends on which tools are in the round, so it is only compared within a round.

### Secondary

- **Model responses** (one count per assistant message in the transcript, subagents included) and **tool calls.**
- **Docs reliance.** The gap between a tool's open-book and closed-book results (§8), plus the number of web searches and fetches in open-book attempts.
- **Recovery.** If the unaided attempt fails, the exact build or test output is forwarded, up to 3 times. Report the share recovered and the cycles needed.
- **In-session friction.** Count of failed commands inside the session (failed builds, type checks, migrations, installs), read from the transcript.
- **API-equivalent cost** and **wall time.** Reported as context. Wall time depends on service load and is never used to rank tools.
- **Failure cause** (§9).
- **Results by starting state** (§6). These are descriptive only. Each task has one starting state, so a difference between states cannot be separated from a difference between tasks.

### Dropped from v1.0

- Outcome bands (Fluent, Functional, Friction, Failure). The thresholds were arbitrary.
- "Hallucinations" and "Documentation dependency" as hand-filled fields. Replaced by failure causes tagged from transcripts.

## 6. Tasks

### Rules

1. **Day-one work.** Each task is something a developer commonly asks for with an ORM.
2. **Independent.** Each task starts from a fixed starting state (rule 6) and stands alone.
3. **Stated contracts.** The prompt states every route, parameter, status code, response shape and script name that the tests rely on. If a test checks it, the prompt says it.
4. **Zero coaching.** The prompt never says how to use the tool: no API names, no file layout, no snippets, no known pitfalls. Only the tool name changes between tools.
5. **Outcome-defined and achievable in every tool.** A task describes an outcome, not a tool feature. The outcome must be achievable in every tool in the round by some reasonable means, including hand-written code or an add-on package. Add-on packages a tool commonly needs are allowed and are listed per tool in the task file. A task is not dropped because one tool has the feature built in and another does not; that difference is part of what is measured.
6. **Three starting states.** In v1.0 the largest differences appeared when the agent had to set the tool up itself. If every task starts from an app where the ORM is already wired in, the agent can copy the patterns it sees and tools may look the same. So tasks are spread over three starting states:
   - **Cold:** the starter app with mock data and no ORM.
   - **Thin:** the ORM is installed and connected, with one table and one endpoint wired. There is little to copy.
   - **Full:** the ORM is fully wired across the app (schema, seed, queries, API routes).
7. **Database names.** Where a test reads the database directly, the prompt states the table and column names. Where possible, tests observe behaviour through the API instead, so that no tool is forced into extra naming configuration.

### Task list (first round, about 12)

| # | Start | Task | What it exercises |
|---|---|---|---|
| 1 | Cold | Set up the ORM and replace the mock data | Install, config, schema, seed, first queries |
| 2 | Cold | Connect the ORM to an existing, populated database and expose one table | Mapping an existing schema, by introspection or by hand |
| 3 | Thin | Add related tables and an endpoint that joins them | Relations, foreign keys |
| 4 | Thin | Add a column with a migration and backfill | Schema change workflow |
| 5 | Thin | Filtering, sorting and pagination on a list endpoint | Query building |
| 6 | Thin | Move a record between parents in a transaction | Transactions, rollback |
| 7 | Thin | Upsert endpoint | Conflict handling |
| 8 | Thin | Enum and JSON columns | Column types |
| 9 | Thin | Ranked-per-group report endpoint | A query most tools cannot express in their main API (for example a window function) |
| 10 | Full | Soft delete with archive and restore across existing queries | Changing existing code safely |
| 11 | Full | Nested read with a bounded number of queries | The number of queries must not grow as rows are added |
| 12 | Full | Aggregate report endpoint (counts and group-by) | Aggregation |

Final prompts and contracts are written in Phase 3. Tasks may be added, changed or dropped there if they fail the rules above or the test rules below.

### Staging

The full suite needs about 72 reference solutions and, by a rough estimate, 700 to 1,200 attempts across validation and collection. That is too much to build before knowing whether the design works. So:

1. **Slice.** Three tools (Prisma, Drizzle, TypeORM), three tasks (one cold, one thin, one full), open book only. Nine reference solutions. Run the noise and headroom checks (§12) on it.
2. **Decide.** If tools separate, continue. If not, change the task design and repeat the slice.
3. **Widen.** Add the remaining tasks, then the remaining tools, then the closed-book and second-model batches.

## 7. Tests

### What tests may check

1. **API and database level only.** Tests call HTTP endpoints and, where rule 7 of §6 allows, read the database. No UI selectors.
2. **One suite per task, shared by all tools.** Tests never branch on the tool name.
3. **No empty passes.** Every test asserts that it received data to check. A test that loops over an empty list fails.
4. Each task has two suites: **new-behaviour tests**, which describe the task, and **regression tests**, which check that what worked in the starting state still works.

### Verification procedure

After the agent finishes, the harness does the same thing for every tool:

1. Stop anything the agent left running.
2. Drop and recreate the database. For tasks that begin with existing data, load the task's fixture.
3. Run the scripts the prompt named (for example migrate, then seed).
4. Build.
5. Start the app and run the regression tests, then the new-behaviour tests.

Because the database is rebuilt from the agent's own scripts, a schema change that only exists in the agent's leftover database does not pass.

### Proving the tests

For every (tool, task) pair, checked automatically in CI:

- New-behaviour tests **fail on the starting state.**
- All tests **pass on the reference solution.**
- New-behaviour tests **fail on at least one known-bad solution**: a plausible but wrong implementation written for that task (for example, a move that is not transactional, or a filter that is ignored).
- Regression tests pass on the starting state.

A task is not used until all four hold for every tool in the round.

Tests are never visible to the agent (§8).

**Reference solutions** exist only to validate tests. They never enter a score. They are written with help from models in the same family as the agent under test, then checked by the CI rules above and by a human. This is stated in the published limitations.

## 8. Isolation and pinning

Each attempt runs in a fresh container:

- A clean agent configuration: no personal settings, memory, plugins, connectors or project instructions.
- The workspace contains only the starting state. The repo, the tests, reference solutions and other tools' results are not mounted.
- Its own PostgreSQL instance, empty unless the task supplies a fixture.
- Tests run from outside the container, after the agent finishes.

**Open book is the primary mode.** Developers use agents that can search the web and read docs, so that is what the headline results measure. The agent's built-in web search and web fetch are enabled. No extra docs servers or plugins are installed. Every URL the agent fetches is recorded from the transcript, because docs change and open-book results describe the docs as they were on the run date.

**Closed book is the comparison mode.** A reduced batch is run this way. It shows how much of a tool's result rests on what the model already knows.

**Network rules.** Disabling the agent's web tools is not enough, because its shell can still reach the network.

- Closed book: the container may reach only the model service and the npm registry. Everything else is blocked at the network level.
- Open book: the container may reach the web, except this benchmark's own repository and its known copies.
- Published tests and reference solutions carry a unique marker string. Every transcript is scanned for the marker and for the repository address. A hit voids the attempt and is reported.

In both modes the agent can read whatever ships inside the installed packages (types, bundled docs). That is part of what a tool offers an agent. It also means closed book does not hide a tool's current API from the agent.

**Pinned per round and recorded per attempt:**

- Model ID as reported by the agent's own output, agent CLI version (auto-update off), reasoning effort level, subagent model.
- Framework version and Node version (in the container image).
- Tool versions. Thin and full starting states carry a lockfile. For cold tasks, installs resolve as of the round freeze date. **[verify]** that npm's date cutoff setting does this reliably.
- Starting-state commit hash, task version, harness version, date.

**[verify]** how the agent authenticates inside a container on a subscription. If it cannot, the fallback is a clean configuration directory on the host, with the workspace outside the repo, and the limitation is published.

**Before publishing,** transcripts are scanned and any credential or token is removed.

## 9. Evidence and failure causes

- The full transcript of every agent invocation is saved and published.
- Every failed unaided attempt gets one primary cause. Where two apply, the earliest one in the transcript wins.

| Cause | Meaning |
|---|---|
| Nonexistent API | The agent used a method, option or import the tool never had |
| Outdated API | The agent used something from an older major version |
| Configuration | Bundler, compiler, environment or tool setup |
| Logic | The tool was used correctly but the query or behaviour is wrong |
| Contract miss | The agent ignored something the prompt stated |
| Budget | The agent was still working when it hit the cap |
| Task defect | The prompt or test is wrong or unclear |
| Infrastructure | Stall with no agent activity, rate limit, service error, container fault. The attempt is voided |

- A first pass tags causes automatically. A second, independent pass tags a sample. Disagreements and unclear cases are decided by a human, and the agreement rate is published with the tagging guide and every tag.
- **When a task defect is found,** the task is fixed and re-run for every tool, not only the one where it was noticed. Results from the old version are discarded for all tools.

## 10. Tool versus agent

A statement like "tool X is harder for agents" needs more than one agent.

- A reduced batch is repeated on a second model.
- **"Rankings agree"** means: every tool that is distinguishable from the all-tools median on one model (§11) falls on the same side of the median on the other. Tools that are not distinguishable on either model do not count for or against.
- If rankings agree, the claim is made for "Claude Code agents", and no wider.
- If they disagree, each result is published only for its own model.
- Both models are from one vendor and one agent product. This is a weak test. No claim about "AI coding agents" in general is made until another vendor's agent has been run through a harness adapter. That is future work.

## 11. Statistics

The data is tools × tasks × repetitions. Two facts shape the analysis:

- **Tasks limit precision, not repetitions.** With about 12 tasks, adding repetitions sharpens each task's median but does not make the set of tasks more representative. A rough estimate from v1.0 suggests about ±20% on a tool's effort ratio with 12 tasks. That estimate is unverified and is replaced by the slice's measurement.
- **Success rates will sit near 100% for some tools.** A bootstrap gives a zero-width interval there, which is false confidence.

So:

- **Effort intervals.** A paired bootstrap: tasks are resampled, and the same resampled tasks are used for every tool, with repetitions resampled within each task. 95% intervals.
- **Success-rate intervals.** Wilson intervals, per tool, over attempts. Reported with the caveat that attempts on the same task are not independent.
- **Comparisons.** Each tool is compared with the all-tools median, not with every other tool. With six tools that is six comparisons, corrected with the Holm method. A tool is reported as above or below the median only if the corrected interval excludes zero and the difference exceeds the noise floor (§12, check 1). Otherwise it is "not distinguishable".
- **Per-state and per-task results** are shown without intervals and are labelled descriptive.
- **Sample size.** The slice uses 3 repetitions per (tool, task). The number of repetitions and the number of tasks for the full round are set from the slice's variance. The working target is to detect an effort ratio of 1.25 against the median. If 12 tasks cannot support that, the options are more tasks or a larger published threshold. The choice is recorded in `docs/VALIDATION.md` before the full collection.
- **No changes after the fact.** Primary metrics, the task list and the exclusion rules are frozen before the full collection. Any later change is listed in the published report.

## 12. Validation study and pass criteria

Nothing is published until checks 1, 3, 4 and 5 pass. Results go in `docs/VALIDATION.md` with the supporting run files.

| # | Check | Passes when |
|---|---|---|
| 1 | **Noise.** Run one tool twice as if it were two tools | The interval for the gap between the two batches includes zero **and** is narrower than the target difference (§11). A wide interval is a fail, not a pass |
| 2 | **Prior result.** TypeORM against Drizzle | Not pass or fail. See below |
| 3 | **Control.** A case built to be harder (see below) | It shows higher effort or lower success than its unhandicapped twin, beyond the noise floor |
| 4 | **Artifacts.** Read every failed transcript in the pilot | No task fails for the same non-tool reason across tools. No "task defect" causes remain |
| 5 | **Headroom.** Look at the spread | At least one tool is distinguishable from the median on effort after correction, and the result repeats in a second batch. If every tool's unaided success is 95% or higher, success rate is declared uninformative for this round and only effort is reported as primary |

**Check 2 is a prediction, not a gate.** v1.0 measured TypeORM at about twice the cost and wall time of Drizzle, with chained tasks and unreliable effort counts (§1). The v2 prediction is: on the cold setup task, TypeORM needs more output tokens than Drizzle, beyond the noise floor. If that holds, it supports both results. If it does not, the transcripts are read to find out why. Either the gap was an effect of chaining or of the older model, which is a finding to publish, or the v2 task hides the friction, which is a defect to fix. The outcome is reported either way.

**Check 3, the control.** The benchmark must detect friction that is known to exist. Because the agent can read installed type files, simply running a new tool version closed book is not a clean handicap. The control is built in this order of preference:

1. **A renamed twin.** Take one tool in the round and publish a private copy under a new package name with its public identifiers renamed. It behaves the same but matches nothing the model has seen. Run it closed book against the original. **[verify]** in Phase 2 that this can be scripted for at least one tool at reasonable cost.
2. If that is not practical, add a little-known ORM with few public examples and compare it with the mainstream tools. This is weaker, because that tool may differ in other ways.

Which control is used, and why, is recorded in `docs/VALIDATION.md` before it is run.

**If check 5 fails,** the tasks are too easy for this model and need redesign before the benchmark can say anything. The slice (§6) runs checks 1 and 5 early.

## 13. Budgets, timeouts and voided attempts

- **Budget.** Each agent invocation has an output-token cap as the main limit, set from slice data so that a normal attempt finishes well inside it. **[verify]** the value. A 30-minute wall-clock cap is a safety net only.
- **Budget exceeded.** If the agent hit the token cap, the attempt is a failure with cause "Budget" (§5, §9).
- **Wall-clock cap reached.** The transcript decides. If the agent was producing output steadily, the attempt is a "Budget" failure. If the transcript shows gaps with no activity, rate-limit messages or service errors, the attempt is voided as infrastructure. A slow service must not become a tool failure.
- **Voids.** A voided attempt is re-run. After two voids the (tool, task) pair is flagged and reported, not scored. Voided attempts are kept and listed. They are never silently dropped.
- **Environment.** No other agent sessions on the same account during a batch. A pre-flight script enforces what it can and aborts otherwise.

## 14. Publishing and freshness

Each round publishes:

- Results with intervals, and failure causes per tool.
- All run logs and transcripts, with credentials removed.
- This spec, the validation report, and exact re-run instructions.
- The round's pins: date, model, agent version, framework and tool versions.

Results are dated. A round is re-run when the pinned model is replaced or a tool ships a major version. Old rounds stay available so changes over time are visible.

Before a round is published, each tool's maintainers get that tool's failure list and a short window to point out task defects.

## 15. Known limitations (to be published with results)

- One framework and one language.
- One agent product and two models from one vendor.
- About 12 tasks. Precision is limited by the number of tasks.
- Each task has one starting state, so starting-state results are descriptive.
- Open-book results depend on the state of each tool's docs and of web search on the run date. They cannot be reproduced exactly later.
- No tool-specific docs servers or plugins were installed. Tools that offer one may do better in real use.
- Tasks are small and well specified. Large, vague tasks may behave differently.
- Reference solutions were written with help from the same model family.
- Training data is part of what is measured. A tool the model knows well scores better.
- Results age. They describe one model and one set of tool versions on one date.

## 16. Effort and run volume

- Building: 3 starting states per tool, about 72 reference solutions, a known-bad solution per task, and the CI checks. This is the largest piece of work.
- Running: by a rough estimate, 700 to 1,200 attempts across the slice, validation, both modes, both models and the full collection, at several minutes each and one at a time. That is on the order of 100 hours of runs. On a subscription this spreads over many nights.
- The staging in §6 exists so that the first decision point comes after 9 reference solutions and a few dozen attempts, not after all of it.

## 17. Later work, in order

1. Tool-configured variant: each tool's own docs server or agent plugin installed.
2. Auth category, starting with self-hostable tools that need no outside account.
3. Other agents.
4. Other frameworks.
