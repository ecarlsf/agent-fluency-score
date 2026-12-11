# Agent Fluency Score v2 — Replication Study Design

Status: **draft for approval**. Once approved, this replaces `BENCHMARK_PROTOCOL.md` (v0.1) as the governing document.

This is a plan for one study, not a benchmark or a ranking. It asks whether the one notable result in v1.0 holds up when the known flaws are removed. A wider benchmark is only worth building if it does (§14).

Items marked **[verify]** depend on a fact not yet checked. They are settled during the shakedown (§10), before the design is frozen.

---

## 1. What v1.0 showed, and why it is not enough

v1.0 (March 2026) ran four ORMs through five chained tasks. One result stood out:

| | TypeORM (2 runs) | Drizzle, Kysely, Prisma (7 clean runs) |
|---|---|---|
| Cost per run | $13.79, $16.03 | $6.86 – $11.32 |
| Wall time per run | 31.5, 34.6 min | 14.5 – 19.8 min |

Two further runs (Kysely run 2, Prisma run 3) are left out of the right-hand column because each contains a task that timed out and was recorded as $0 and 0 seconds.

That result cannot be trusted as it stands:

| Problem | Evidence in `runs/` and `cli/` |
|---|---|
| Run order was fixed | TypeORM ran last in every round. Its run 2 is missing, in a gap right after a run that timed out. A time-of-night or service-load effect cannot be ruled out. |
| Tasks were chained | All five tasks shared one session. A long first task made every later task cost more. |
| Effort counts are unreliable | Turns and tokens came from an end-of-run summary that sometimes covers only the last step. Example: TypeORM run 1, task 5 records 1 turn and 69 output tokens for $3.95. |
| The effect is not in output tokens | On task 1, TypeORM cost 3.4 times Drizzle ($5.98 against $1.78) for 1.3 times the output tokens. The difference is in what the agent read. |
| Most scored failures were not tool friction | Task 3 failed first attempt in 9 of 11 runs across all four ORMs. Two more failures were timeouts. |
| Some tests pass on nothing | The status-filter tests loop over the returned list, so an empty list passes. |
| The agent was not isolated | It ran with the operator's personal configuration, inside the repo, with tests and other tools' solutions two folders up. One final message reports "All 16 tests passed", which suggests it ran the hidden tests. No transcript exists to confirm. |
| Nothing was pinned or recorded | Model, agent version and tool versions. |
| Two TypeORM runs | Too few to say anything. |

## 2. The question

> When an agent adds an ORM to an existing Next.js app, does TypeORM cost more than Prisma, Drizzle and Kysely, once run order is randomised, tasks are independent, the agent is isolated and versions are pinned?

The study reports the answer whichever way it comes out.

**It does not claim** that any tool is better or worse for people, that the result holds for other agents, models or frameworks, or why a difference exists.

## 3. Design

| | |
|---|---|
| Tools | Prisma, Drizzle, Kysely, TypeORM (the v1.0 four) |
| Tasks | 5 (§4) |
| Repetitions | 5 per (tool, task) |
| Attempts | 4 × 5 × 5 = 100, plus sentinels (§6) |
| Agent | Claude Code 2.1.323, `claude-opus-5-5`, one fixed reasoning-effort setting |
| Starter app | `orm-starter-app` as in v1.0 (Next.js 14.2, mock data, no ORM) |
| Tool versions | Whatever npm resolves as of the freeze date, recorded per attempt. **[verify]** that npm's date cutoff works; if not, versions are recorded and the spread is reported |
| Web access | The agent's default. Searches and fetches are counted and every fetched address is recorded. v1.0 logged none |

An **attempt** is one (tool, task, repetition): a fresh workspace, a fresh database and a fresh agent session. Nothing carries over between attempts.

## 4. Tasks

Every task starts from the same ORM-free starter app, for every tool. No starting code is written per tool, so no tool can gain or lose from how the author wired it in.

Each task asks the agent to set up the ORM and deliver one feature. The features are the five from v1.0:

| # | Feature delivered on top of setup |
|---|---|
| 1 | Replace mock data with database reads on pages and API routes |
| 2 | Create-task endpoint and dashboard counts |
| 3 | Filtering and pagination on the task list endpoint |
| 4 | Move a task between projects in a transaction |
| 5 | Soft delete with archive and restore |

**All five tasks include setup.** They are five views of the cost of going from no ORM to a working feature, not five separate skills. This is deliberate: setup is where v1.0's difference appeared. It is also a limit, stated in §13.

Prompt rules:

1. **Stated contracts.** The prompt states every route, parameter, status code and response shape the tests check, and the name of the script the harness will run to build the database from empty (§5).
2. **Zero coaching.** Nothing about how to use the tool. Only the tool name changes between tools.
3. Prompts are fixed at the freeze (§10) and published with the results.

The cause of v1.0's task 3 failures is found and removed before the freeze: either the prompt gains the missing contract or the test is corrected.

## 5. Tests and verification

Tests are the v1.0 ORM tests, corrected:

- They check HTTP responses only. No UI selectors.
- One suite per task, shared by all tools.
- Every test asserts that it received data to check. An empty list fails.

**Verification procedure,** identical for every tool, run by the harness after the agent finishes:

1. Stop anything the agent left running.
2. Drop and recreate the database.
3. Run the database setup script named in the prompt. It must work from an empty database with no terminal attached. The prompt says so.
4. Build.
5. Start the app and run the task's tests.

**Proving the tests,** before the freeze, run locally with logs committed:

- Each task's tests fail on the starter app.
- Each task's tests pass on one reference app per tool. The apps left by v1.0 in `runs/orm/<tool>/` are the starting point; each is brought up to the corrected tests.
- Each task's tests fail on one deliberately broken solution.

Tests and reference apps are never visible to the agent (§7).

## 6. Run order

Fixed order was the largest uncontrolled factor in v1.0.

- The 100 attempts are run in 5 blocks. Each block contains every (tool, task) pair once, in random order.
- The random seed and the resulting order are committed before the first attempt.
- **Sentinel.** Every running session starts and ends with the same fixed attempt (Drizzle, task 1). Sentinels are not part of the analysis. They show whether the service was unusually slow or costly that night. A session whose sentinels differ sharply from the others is flagged in the report.
- No other agent sessions run on the account during a session. A pre-flight script checks what it can and aborts otherwise.

## 7. Isolation

- A clean agent configuration: no personal settings, memory, plugins, connectors or project instructions.
- The workspace is outside the repo and holds only the starter app.
- A container is used if the agent can authenticate inside one on a subscription. **[verify]** If not, a clean configuration directory on the host is used and the report says so.
- The corrected tests and reference apps stay off the public repository until all attempts are done.
- The v1.0 solutions are already public. Every transcript is scanned for this repository's address. A hit voids the attempt and is reported.
- After each attempt the agent's configuration directory is compared with its state before. Any change (for example, from a package install script) voids the attempt and is reported.
- The full transcript of every agent invocation is saved.

What this does not do: it does not restrict the network, and it does not stop a package from printing text the agent reads. Both are disclosed.

## 8. What is measured

Recorded for every attempt:

- Pass or fail after the agent's first response (**unaided**).
- If it failed: the exact build or test output is sent back, up to 3 times. Pass or fail after that (**recovered**).
- API-equivalent cost as reported by the agent, for the unaided phase and in total.
- Input, cached and output tokens, model responses and tool calls, summed from the transcript. **[verify]** how to sum these without double counting.
- Wall time, web searches and fetches, installed tool versions.

**Primary outcome: cost to a passing result.** This is the total cost of an attempt that ends in a pass, unaided or recovered. An attempt that never passes is ranked as worse than every attempt that did. Cost is used because it reflects what the agent reads as well as what it writes, which is where v1.0's difference was.

**Budget.** Each invocation has a cap on model responses and a 30-minute wall-clock cap. **[verify]** values in the shakedown; both are fixed at the freeze. An attempt that hits a cap while the agent is working counts as not passing. An attempt that stalls with no agent activity, or hits a rate limit or service error, is voided and re-run; voids are listed in the report.

## 9. Analysis

Everything in this section is fixed at the freeze.

**The test.** For each task, TypeORM's attempts are compared with the pooled attempts of the other three tools on the primary outcome. A one-sided permutation test, stratified by task, on rank sums. Significance level 0.05.

**The effect size.** For each task, TypeORM's median cost to pass divided by the median of the other three tools pooled. The five ratios are reported individually and as a median, with a bootstrap interval that resamples attempts within task.

**The verdict,** decided by these rules and nothing else:

| Verdict | Condition |
|---|---|
| Replicated | Test is significant **and** the median ratio is 1.5 or more |
| Not replicated | The upper end of the ratio's interval is below 1.25 |
| Inconclusive | Anything else |

v1.0's ratio was about 1.9 on cost per run.

**Reported without testing:** unaided and recovered pass rates per tool and task; token and time figures; comparisons among Prisma, Drizzle and Kysely; results per tool version if versions varied. These are descriptive. No tool is labelled better or worse on them.

**Presentation.** Every attempt is plotted, per task and tool. There is no composite score and no ranking.

**Failures.** Each attempt that fails unaided is read and given one cause by one person, using a short published guide: nonexistent API, outdated API, configuration, logic, contract miss, budget, or task defect. If a task defect is found after the freeze, it is reported as a deviation and that task is analysed both with and without.

## 10. Order of work and the freeze

1. **Build.** Harness changes (§5–§8), corrected tests, reference apps, the broken solutions.
2. **Shakedown.** A handful of attempts to check the harness and settle the **[verify]** items and cap values. Shakedown data is never analysed or published as results.
3. **Freeze.** This document, the prompts, the tests' hash, the run order and the analysis script are committed and tagged. The tag is the pre-registration.
4. **Run.** All 100 attempts. No analysis until all are done.
5. **Report.** Results, every transcript, every log, the list of voids and deviations.

Anything changed after the freeze is listed in the report as a deviation, with the reason.

## 11. Size

- About 100 attempts plus roughly 20 sentinels and some re-runs. In v1.0 the setup task took 5 to 18 minutes. That suggests 20 to 30 hours of runs, spread over several nights. This is an estimate.
- Build work is small next to a full benchmark: no per-tool starting states, four reference apps that mostly exist, five broken solutions.

## 12. Publishing

- The report states the verdict first, then the data.
- Transcripts are checked for credentials by pattern and by eye before release.
- The author cites this project professionally. The report says so.
- Maintainers are told when the report is published. Corrections are handled as dated errata.
- **[verify]** before any run: that the agent's subscription terms allow this use and the publishing of its outputs. The author checks this.

## 13. Limits, to be published with the result

- One agent, one model, one framework version, one date.
- Five tasks that all include setup. The study measures cold-start cost with different features, not ongoing work in a codebase that already uses the tool.
- Next.js 14 is no longer current. It is kept to stay close to v1.0.
- Twenty-five attempts per tool. A modest difference may come out inconclusive.
- Reference apps descend from agent-written v1.0 output. They are used only to prove the tests.
- The network is not restricted. Leak checks catch direct fetches of this repository, not every route.
- Results describe the tool versions installed on the run dates.

## 14. What comes after

Decided only once the verdict is in.

- **Replicated:** widen in steps, re-using this harness. More tools; tasks in codebases that already use the tool; a second model; then other categories. Each step gets its own frozen design.
- **Not replicated or inconclusive:** publish that, correct the v1.0 README, and decide whether a different question is worth asking.
