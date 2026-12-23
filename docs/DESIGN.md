# Agent Fluency Score v2 — Study Design

Status: **frozen**. The tag `v2-freeze` marks the exact text, and `FREEZE.md` lists everything fixed with it. This replaces `BENCHMARK_PROTOCOL.md` (v0.1) as the governing document.

This is a plan for one study, not a benchmark or a ranking. v1.0 suggested that one ORM costs an AI coding agent far more than its peers. This study tests whether that gap exists today, under controlled conditions. A wider benchmark is only worth building if it does (§14).

Facts the design depended on were checked during the shakedown (§10), before the freeze. None is left open.

---

## 1. What v1.0 showed, and why it is not enough

v1.0 (March 2026) ran four ORMs through five chained tasks. One result stood out:

| | TypeORM run 1 | TypeORM run 3 | Drizzle, Kysely, Prisma (7 clean runs) |
|---|---|---|---|
| Cost | $13.79 | $16.03 | $6.86 – $11.32 (mean $8.35) |
| Wall time | 34.6 min | 31.5 min | 14.5 – 19.8 min |

On these runs TypeORM's mean cost is 1.8 times the others' mean. Two further runs (Kysely run 2, Prisma run 3) are left out of the right-hand column because each contains a task that timed out and was recorded as $0 and 0 seconds.

That result cannot be trusted as it stands:

| Problem | Evidence in `runs/` and `cli/` |
|---|---|
| Run order was fixed | TypeORM ran last in every round. Its run 2 is missing, in a gap right after a run that timed out. A time-of-night or service-load effect cannot be ruled out. |
| Tasks were chained | All five tasks shared one session and one database, so task costs are not independent of each other. |
| Token and turn counts are unreliable | They were read from a field that sometimes covers only the last step. Example: TypeORM run 3, task 2 shows 45 output tokens in that field and 16,077 in the per-model field, for the same $2.52. Reported cost agrees with the per-model field. |
| Most scored failures were not tool friction | Task 3 failed first attempt in 9 of 11 runs across all four ORMs. The prompt never said what the list endpoint returns when no page is given; agents chose 10 per page, and an earlier task's check then could not find a newly created item. Two more failures were timeouts. |
| Some tests pass on nothing | The status-filter tests loop over the returned list, so an empty list passes. One transaction test is skipped when a count is zero. |
| The agent was not isolated | It ran with the operator's configuration, inside the repo, with the tests and other tools' solutions two folders up. The harness also copied earlier run logs into the workspace. One final message reports "All 16 tests passed", which suggests the agent ran the hidden tests. No transcript exists to confirm. |
| Little was pinned | No model was pinned. `claude-opus-4-6` appears in the cycle logs of each tool's last run; earlier runs have no model record, and the effort level is not recorded. Tool versions were not pinned; they survive only in each tool's last lockfile. |
| Web use was not measured | The logged zero counts come from a field that may not include the agent's own fetch tool. |
| Two TypeORM runs | Too few to say anything. |

## 2. The question

> Today, when an agent adds an ORM to an existing Next.js app, does TypeORM cost substantially more than Prisma, Drizzle and Kysely, with run order randomised, tasks independent, the agent isolated, and the agent and model versions pinned?

"Substantially" means 1.5 times or more (§9).

**This is a present-day test, not a replication.** It runs on `claude-opus-5-5`; v1.0 ran on `claude-opus-4-6`. Whatever the outcome, it says nothing about whether v1.0's gap was real in March. The study reports its answer whichever way it comes out.

**It does not claim** that any tool is better or worse for people, that the result holds for other agents, models or frameworks, or why a difference exists.

## 3. Design

| | |
|---|---|
| Tools | Prisma, Drizzle, Kysely, TypeORM |
| Tasks | 5 (§4) |
| Repetitions | 5 per (tool, task) |
| Attempts | 4 × 5 × 5 = 100, plus sentinels (§6) |
| Agent | Claude Code 2.1.323, `claude-opus-5-5`, reasoning effort `high`, passed explicitly on every invocation |
| Starter app | `orm-starter-app` (Next.js 14.2, mock data, no ORM), cleaned as in §7 |
| Tool versions | Not pinned. Each attempt gets whatever npm serves at that moment. Installed versions are recorded per attempt and the spread is reported (see below) |
| Time zone | UTC for the agent, the setup script, the build, the app and the database server. Off UTC, some tools return wrong dates and others do not (`docs/CONTRACTS.md` §9) |
| Web access | The agent's default. Searches and fetches are counted from tool calls in the transcript, and every fetched address is recorded |

**Why tool versions are not pinned.** The question is what happens when an agent adds an ORM today, so the agent gets what a developer would get. npm's date cutoff was tested on 2026-12-21 and is not a clean freeze: `npm view` ignores it, so an agent can look up a version and then fail to install it, an error no developer would see.

This matters most for Prisma. On that date npm's `latest` tag for `prisma` pointed to a release candidate, 8.0.0-rc.45, while `@prisma/client` resolved to 7.10.1, so a default install mixes two major versions. The other three tools resolved to stable releases. Prisma is not held back or corrected for this. If it makes Prisma cost more, "large gap" becomes harder to reach, because TypeORM must beat every comparator (§9). The three comparisons are reported separately, so the reader can see it.

An **attempt** is one (tool, task, repetition): a fresh workspace, a fresh database and a fresh agent session. Nothing carries over between attempts.

## 4. Tasks

Every task starts from the same ORM-free starter app, for every tool. No starting code is written per tool, so no tool can gain or lose from how the author wired it in.

Every task has the same base, plus one feature:

- **Base (all tasks):** set up the named ORM; provide the database setup script (§5); make every existing route under `/api` read from the database.
- **Feature:**

| # | Feature added to the base |
|---|---|
| 1 | None. The base only |
| 2 | Create-task endpoint and dashboard counts endpoint |
| 3 | Filtering and pagination on the task list endpoint |
| 4 | Move a task between projects in a transaction |
| 5 | Soft delete with archive and restore endpoints |

Pages are out of scope. Only API routes are specified and tested. The exact routes, shapes, defaults and status codes are in `docs/CONTRACTS.md`, which the prompts and the tests both follow.

**Three things the prompts ask for cannot be seen over HTTP,** so no test checks them: that task 4's move runs in a transaction (only "a failed move changes nothing" is tested), that the named tool is used for every query, and anything new in task 2's dashboard counts beyond including created tasks. Whether the tool's package is installed and imported is recorded for every attempt, but never scored.

**Known tool-specific costs.** The contract is written to be neutral, but some costs come from the tools themselves and are part of what is measured. They are listed in `docs/CONTRACTS.md` §9.1 and repeated in the report. Example: TypeORM needs two compiler settings the starter lacks, and it replaces the seed file's ids with its own.

**All five tasks include setup.** They are five views of the cost of going from no ORM to a working feature, not five separate skills. This is deliberate: setup is where v1.0's difference appeared. It is also a limit (§13).

Prompt rules:

1. **Stated contracts.** The prompt states every route, parameter, status code, response shape and default the tests check. For task 3 that includes: with no page or limit, return all matches in id order.
2. **Stated verification.** The prompt says the database setup script must work from an empty database with no terminal attached, that `npm run build` must pass, and that the app is then tested in development mode.
3. **Zero coaching.** Nothing about how to use the tool. Only the tool name changes between tools, written as the tool writes it: Prisma, Drizzle ORM, Kysely, TypeORM.
4. Prompts are fixed at the freeze (§10) and published with the results.

## 5. Tests and verification

**The problem to avoid.** The starter app already serves mock data over HTTP. A test that only checks a response can pass before the agent has done anything. In v1.0's suite, most task 1 and task 2 HTTP checks pass on the untouched starter.

**How tests are made to depend on the database:**

- The starter ships a seed data file whose values differ from the mock data. The setup script must load it. Tests look for values that exist only in the seed file.
- Write tests create a record, the harness restarts the app, and the test reads the record back. In-memory stubs lose it.
- Tests check HTTP responses only. They do not read the database directly, so no tool is forced into particular table or column names.

**Test rules:**

- One suite per task, shared by all tools. No branching on tool name.
- Every test asserts that it received data to check. No conditional skips.
- **Every individual test fails on the untouched starter app.** Not just each suite.

**Verification procedure,** identical for every tool, run by the harness after the agent finishes:

1. Stop anything the agent left running.
2. Drop and recreate the attempt's database.
3. Run `npm run db:setup`, with no terminal attached.
4. Run `npm run build`.
5. Start the app in development mode, request each base route once so first-compile time falls outside any test, then run the task's tests, restarting where a test requires it.

Every step runs in a container, on UTC, against a database server on UTC.

**Proving the tests,** before the freeze, run locally with logs committed:

- Every test fails on the starter app.
- Every test passes on one reference app per tool, through the full procedure above.
- Each task's suite fails on one deliberately broken solution.

**Reference apps.** The apps v1.0 left in `runs/orm/<tool>/` are a starting point only. None has a single setup script that works from empty: Drizzle's migration lacks a column, Kysely creates tables inside its seed script, Prisma's generated client is not committed, and TypeORM relies on automatic schema sync. Each needs real work to meet the procedure. Reference apps exist only to prove the tests and never enter a result.

Tests and reference apps are never visible to the agent (§7).

## 6. Run order, sentinels and voids

Every rule here is applied by a script that is frozen with the design. The operator makes no judgement calls with tool names in view.

**Order.**

- The 100 attempts run in 5 blocks. Each block contains every (tool, task) pair once, in random order.
- The seed is the date of the freeze written as a number. One order is generated from it. Both are committed before the first attempt.

**Sessions.** A running session holds 10 scheduled attempts, so there are about 10 sessions. A session can be shorter if it is stopped early.

**Sentinel.** Every running session starts and ends with the same fixed attempt (Drizzle, task 1). If a stop leaves a session open with no attempt for over an hour, it is closed with its sentinel before a new session opens. Sentinels are not part of the analysis. A session is flagged if either sentinel's cost is below half or above twice the median of all sentinels. Flagged sessions are listed, and the analysis is repeated without them (§9).

**Voids.** An attempt is voided, by script, if any of these holds:

- The result reports a rate-limit or service error.
- An invocation ended in an error, or was killed, without reporting a result and without reaching a cap. The same applies if it reported no cost or no session to resume. The agent is not charged for failures that are not its own. An invocation that completes and reports an error of its own, other than a rate-limit or service error, is not a void: the attempt is a non-pass.
- The transcript shows more than 5 minutes with no event while an invocation is open.
- Any invocation's per-model usage shows a main model other than the pinned one.
- An isolation check fails (§7).
- The harness itself failed (for example it could not reset the database).

A voided attempt is re-run in the next slot. Voids are reported per tool and by reason, and the analysis is repeated with every void counted as a non-pass (§9). Long attempts are more exposed to rate limits, so this check matters.

**Environment.** No other agent sessions run on the account during a session. A pre-flight script checks what it can and aborts otherwise.

## 7. Isolation

- The agent runs in a fresh container per attempt. The attempt's workspace is the only thing mounted, so the repo, the tests, the reference apps and earlier attempts are not there to read. Verification runs in a second container. Details and evidence are in `docs/ISOLATION.md`. The agent authenticates inside the container on a subscription (checked, `docs/ISOLATION.md` §7.1).
- A clean agent configuration: no personal settings, memory, plugins, connectors or project instructions.
- The workspace holds only the starter app. The starter's README and example environment file are made neutral: no mention of the study, no tool name.
- Each attempt gets its own database, on a dedicated database server, with a role that can connect to nothing else. The host's own database server is stopped during sessions, and a pre-flight check refuses to run if a container can reach it.
- Every name the agent can see (workspace path, database, role, host) is random. None contains the tool, task or repetition.
- When a build or test failure is sent back to the agent, paths outside the workspace, test file names and test source lines are removed first, by a fixed rule, and the text is cut to a fixed length. The cleaned tail of the app's server log is included, so a runtime error is visible to the agent whichever tool produced it.
- The corrected tests and reference apps stay off the public repository until all attempts are done.
- The full transcript of every invocation is saved, then moved out of the agent's reach.

**Checks that void an attempt** (applied by script):

- The agent requested this repository's address, in a fetch or a shell command.
- The agent's configuration directory changed outside a fixed allowlist of files the agent writes in normal use.

**Reported for every attempt, but not a void:**

- Paths the agent touched outside its workspace. In the container there is nothing sensitive there. Voiding on them would fall hardest on agents that explore because they are struggling, and re-running those attempts would make a hard tool look cheaper.
- Mentions of this repository in text the agent received, such as a search result.

**Not prevented, and disclosed:** the network is not restricted, a package can print text that the agent reads, and the checks on shell commands are approximate. `docs/ISOLATION.md` §8 has the full list.

## 8. What is measured

Recorded for every attempt:

- **Unaided result:** pass or fail after the agent's first response.
- **Recovered result:** if it failed, the cleaned failure output is sent back in the same session, up to 3 times. Pass or fail after that.
- **Cost:** the sum, over the attempt's invocations, of each invocation's own cost. A resumed invocation reports the running total of its session, so the harness subtracts the earlier total (`docs/ISOLATION.md` §7.2). If the totals cannot be compared, the attempt is a void.
- **Tokens:** from the per-model usage in each invocation's result, not the top-level usage field.
- Model responses, tool calls, web searches and fetches (from the transcript), wall time, installed tool versions.

**Primary outcome: cost to a passing result.**

- For an attempt that passes, unaided or recovered: its total cost.
- For an attempt that never passes: worse than any passing attempt. In ranks it ties for last. In medians it counts as infinite.
- A harness failure is a void, never a non-pass.
- An attempt can only pass if every one of its invocations completed and reported a cost. An invocation that is killed has no cost to report; that attempt is either a non-pass (cap reached) or a void (§6), so its cost is never needed.

Cost is used because it is the one figure v1.0 recorded consistently, and it reflects what the agent reads as well as what it writes.

**Budget.** Each invocation has a cap on model responses and a 45-minute wall-clock cap. Reaching either ends the attempt as a non-pass, with no recovery cycle. The response cap is set by rule, not by judgement: four times the largest count seen in the shakedown's task 5 attempts (§10). Those five attempts used 15 to 23 responses, so the cap is **92**. The agent has no setting for this, so the harness counts responses and stops the agent itself.

## 9. Analysis

Everything in this section is fixed at the freeze, as a committed script.

**The tests.** Three one-sided permutation tests on the primary outcome, each stratified by task: TypeORM against Prisma, against Drizzle, and against Kysely. Rank sums with mid-ranks for ties. The p-values are exact: every relabelling within each task is counted. Significant means p ≤ 0.05. TypeORM must beat each comparator, so no correction is applied. A pooled comparison is not enough: it could be driven by one cheap comparator.

**The effect size.** For each task, TypeORM's median cost to pass divided by the median of the other three tools' attempts pooled. The headline figure is the median of the five task ratios. Its interval is a 95% percentile bootstrap with 10,000 resamples, resampling attempts within each tool-and-task cell. If both medians for a task are infinite, that task is left out of the ratio and reported.

**The verdict,** decided by these rules and nothing else:

| Verdict | Condition |
|---|---|
| Large gap | All three tests significant **and** the headline ratio is 1.5 or more **and** the upper end of its interval is 1.5 or more |
| No large gap | The upper end of the ratio's interval is below 1.5 |
| Inconclusive | Anything else |

"No large gap" means a gap of 1.5 times or more is ruled out. It does not mean no gap. If the tests are significant but the interval sits below 1.5, the report says there is a smaller gap and gives its size.

**What this design can detect.** A simulation of this test and rule (`cli/scripts/analysis/output/simulation.md`) was run at four levels of noise, from a within-cell spread of log cost of 0.10 up to 0.55. With a true ratio of 1.9, the result is "inconclusive" in under 1 case in 100 at low noise, about 1 in 10 at 0.40 and about 1 in 3 at 0.55. With a true ratio of 1.5, it is "large gap" in 2 to 5 cases in 10 and "inconclusive" in most of the rest. With no gap, it is "no large gap" in nearly every case at low noise, 6 to 7 in 10 at 0.40 and 3 in 10 at 0.55. A false "large gap" with no true gap came up in at most 2 studies in 1,000. How noisy real attempts are is not known until the shakedown. The remaining edge cases of the analysis are fixed in `docs/ANALYSIS.md`.

**Sensitivity analyses,** also fixed in advance and reported beside the main result. None of them can change the verdict:

- Every void counted as a non-pass.
- Flagged sessions removed.
- Any task found defective after the freeze removed.
- Unaided cost only, with unaided failures as non-passes.

**Reported without testing:** pass rates, tokens, time and web use per tool and task; comparisons among the three comparators; results by tool version if versions varied. No tool is labelled better or worse on these.

**Presentation.** Every attempt is plotted, per task and tool. No composite score and no ranking.

**Failures.** Each attempt that fails unaided is read and given one cause by one person, using a guide frozen with the design: nonexistent API, outdated API, configuration, logic, contract miss, budget, or task defect.

## 10. Order of work and the freeze

1. **Build.** Harness changes (§5–§8), corrected tests, reference apps, broken solutions, the scripts for order, voids and analysis.
2. **Shakedown, on Drizzle only.** Five attempts on task 5 and one on each other task. This checks the harness, settles the open facts and sets the response cap by the rule in §8. TypeORM is not run before the freeze, so no setting can be tuned with its behaviour in view. Shakedown data is never analysed or published as results.
3. **Freeze.** The following are committed and tagged:
   - this document, the prompts and the seed data file
   - the tests (by hash; they stay private until the runs are done)
   - the harness commit
   - Node, PostgreSQL and agent versions, the reasoning-effort setting, and the versions npm serves by default for each tool's packages on that date
   - the run order and seed
   - the scripts for voids, sentinels and analysis, and the simulation
   - the allowlists in §7, the rule for cleaning failure output, and the failure-cause guide

   The tag's commit hash is posted on the tracking issue the same day, so the date is recorded outside the repository.
4. **Run.** All 100 attempts. No analysis until all are done.
5. **Report.** The verdict, every attempt, transcript and log, and the lists of voids, flagged sessions and deviations.

Anything changed after the freeze is listed in the report as a deviation, with the reason. A deviation cannot change which analysis decides the verdict.

## 11. Size

- About 100 attempts, roughly 20 sentinels, 10 shakedown attempts and some re-runs.
- An attempt covers setup, the feature, verification and possibly recovery. Expect 15 to 25 minutes each, longer for TypeORM. That is 35 to 55 hours of runs and, at v1.0's rates, several hundred dollars of API-equivalent usage. These are estimates.
- On a subscription the usage limit, not the hours, sets the pace. Expect weeks, and expect rate-limit voids.
- Build work is larger than "small": the harness changes for independent attempts and isolation, four reference apps that need real rework, and new tests.
- Most likely to go wrong: usage-limit voids, a forced agent update mid-study, and setup-script failures dominating unaided results.

## 12. Publishing

- The report states the verdict first, then the data.
- Transcripts are checked for credentials by pattern and by eye before release.
- Study runs use a work folder outside any home folder, so the records do not hold the author's username. This was checked on the shakedown records. All records are searched again for usernames, email addresses and computer names before release.
- The author cites this project professionally. The report says so.
- Maintainers are told when the report is published. Corrections are handled as dated errata.
- The author checked before the freeze that the agent's subscription terms allow this use and the publishing of its outputs.

## 13. Limits, to be published with the result

- One agent, one model, one framework version, one date.
- A different model from v1.0. The study cannot confirm or refute v1.0.
- Five tasks that share a base. The study measures cold-start cost with different features, not ongoing work in a codebase that already uses the tool.
- Next.js 14 is no longer current. It is kept so that the starter app is unchanged.
- Twenty-five attempts per tool. A gap near 1.5 times is likely to come out inconclusive.
- Only API routes are tested. Pages are not.
- Task 4's transaction and "use the named tool for every query" are asked for but cannot be tested over HTTP.
- Reference apps descend from agent-written v1.0 output. They are used only to prove the tests.
- The network is not restricted. Leak checks catch direct fetches of this repository and reads outside the workspace, not every route.
- Results describe the tool versions installed on the run dates. Versions can change during the study, and Prisma's default install was a release candidate when the design was written (§3).

## 14. What comes after

Decided only once the verdict is in.

- **Large gap:** widen in steps, re-using this harness. More tools; tasks in codebases that already use the tool; a second model; then other categories. Each step gets its own frozen design.
- **No large gap or inconclusive:** publish that. Add a note to the v1.0 README that the gap was not found on a current model under controlled conditions, without claiming what caused it in v1.0. Then decide whether a different question is worth asking.
