# Analysis scripts (v2)

These scripts are the pre-registered analysis of `docs/DESIGN.md` §6, §8 and §9. After the freeze they do not change. Each rule below names the function that applies it. Where the design is silent, the choice made here is listed in "Choices the design does not make" at the end, with the alternative.

Input is the run-log format in `docs/RUN_LOG_FORMAT.md` (schemaVersion 1). Nothing else is read.

## Files

| File | What it does |
|---|---|
| `cli/src/analysis/constants.ts` | Every fixed number: tools, tasks, pinned model, α, 1.5, seeds, resamples, sentinel rule. |
| `cli/src/analysis/prng.ts` | Seeded random numbers (xoshiro128**, seeded by splitmix32). Integer arithmetic, so any machine gives the same sequence. Checked against the published reference sequence. `Math.random` is never used. |
| `cli/src/analysis/records.ts` | Reads `runs/v2/orm/<tool>/task<N>/rep<R>/attempt.json`, the `previous/<id>/attempt.json` files and the transcripts. |
| `cli/src/analysis/schedule.ts` | Run order and the session rule. |
| `cli/src/analysis/voids.ts` | Void rules. |
| `cli/src/analysis/sentinels.ts` | Sessions and sentinel flags. |
| `cli/src/analysis/stats.ts` | Mid-ranks, medians, the stratified permutation test, ratio of medians, percentiles. |
| `cli/src/analysis/analysis.ts` | Tests, effect size, bootstrap, verdict. The same `analyze` runs on the real data, on each sensitivity data set and in the simulation. |
| `cli/src/analysis/study.ts` | From `runs/v2` to every number: completeness, voids, sessions, main analysis, sensitivity analyses, descriptive tables. |
| `cli/src/analysis/report.ts`, `plot.ts` | The report folder: `report.json`, `report.md`, `attempts.svg`. |
| `cli/src/analysis/simulate.ts` | The simulation model. |
| `cli/src/analysis/fake-record.ts`, `sim-tree.ts` | Fake records in the exact run-log format, for tests and the end-to-end check. Never used on real data. |
| `cli/scripts/analysis/*.ts` | The commands below. |
| `cli/scripts/analysis/output/` | Committed simulation output and a report made from a simulated `runs/v2` tree. |
| `cli/test-unit/analysis/` | Unit tests and the fixture records. |

## Commands

Run from `cli/`.

```bash
# Before the first attempt: make and commit the run order.
npx tsx scripts/analysis/schedule.ts generate --seed <n> --out ../runs/v2
npx tsx scripts/analysis/schedule.ts check --schedule ../runs/v2/schedule.json

# During the runs: what to run next. Add --end-session to close the session.
npx tsx scripts/analysis/schedule.ts next --schedule ../runs/v2/schedule.json --runs ../runs/v2
npx tsx scripts/analysis/schedule.ts next --schedule ../runs/v2/schedule.json --runs ../runs/v2 --end-session

# Any time: voids and sentinel flags.
npx tsx scripts/analysis/voids.ts --runs ../runs/v2
npx tsx scripts/analysis/sentinels.ts --runs ../runs/v2 --schedule ../runs/v2/schedule.json

# After all 100 attempts: the report. --defective-task N (repeatable) names a task found defective after the freeze.
npx tsx scripts/analysis/report.ts --runs ../runs/v2 --schedule ../runs/v2/schedule.json --out ../reports/v2

# Checks
npx tsc -p scripts/analysis/tsconfig.json
node --import tsx --test test-unit/analysis/*.test.ts
npx tsx scripts/analysis/simulate.ts --out scripts/analysis/output --runs 1000
```

The report refuses to run unless all 100 scheduled attempts have a finished, non-void latest record. `--incomplete` makes it run anyway and stamps `NOT A RESULT` at the top of `report.md`, in `report.json` (`"stamp"`) and on the plot.

## Run order (§6)

`makeSchedule(seed)`. Five blocks. Block b holds repetition b of each of the 20 (tool, task) pairs, once each. The pairs start in a fixed order (Prisma, Drizzle ORM, Kysely, TypeORM; tasks 1 to 5 within each tool) and are shuffled by Fisher–Yates, last element first, with one generator that runs on from block 1 to block 5. Slots are numbered 1 to 100. The schedule file holds the seed, so `schedule.ts check` regenerates it and compares. A unit test fixes the SHA-256 of the slots for seed 2027, so a change in the generator or the shuffle fails the test.

## Session rule (§6)

`nextAction`. Given the schedule, the state of every slot and sentinel folder, and whether the operator wants to end the session, it names one next attempt:

1. A record still marked `running`: wait. If no harness process is running it, it crashed; the next step re-runs it.
2. The latest sentinel is void: re-run it in the same folder.
3. No session open: open one with the next sentinel.
4. Session open and the operator asks to end it, or all 100 slots are valid: close it with the next sentinel.
5. A scheduled slot whose latest record is void: re-run the earliest such slot, in schedule order. This is "re-run in the next slot".
6. Otherwise: the first slot in schedule order with no record.

Sentinels (Drizzle ORM, task 1) are stored at `drizzle/task1/rep1001`, `rep1002`, and so on. Sentinel 2s−1 opens session s and sentinel 2s closes it. A session is open when an odd number of sentinel folders exist. The harness accepts any positive repetition number, so sentinels never share a folder with the 100 scheduled attempts. Nothing outside `runs/v2` keeps state: the rule reads only the records.

## Voids (§6, §7, §8)

`classifyVoid(record, transcripts)` returns a list of reasons; an empty list means not void. A void is never a non-pass: the slot is re-run. Rules, and the fields each one reads:

| Rule | Voids when | Fields read |
|---|---|---|
| `service_error` | An invocation's result is an error (`isError === true`) and its text matches one of: `rate limit`, `usage limit`, `too many requests`, `overloaded`, `API Error`, `internal server error`, `service unavailable` (case-insensitive; list in `SERVICE_ERROR_PATTERNS`). | `invocations[].isError`, `invocations[].resultText` |
| `silence` | Within one invocation, two consecutive transcript lines more than 5 minutes apart (strictly more than 300,000 ms) while the invocation is open. Open runs from the `invocation_start` line to the `invocation_end` line, or to the last line if there is no end line. Every line counts as an event, including harness lines. | `invocations[].transcriptFile`; each line's `t` and `harness` |
| `wrong_model` | The attempt's main model is not the pinned `claude-opus-5-5`. A date suffix (`claude-opus-5-5-YYYYMMDD`) counts as the pinned model. A null main model (no usage reported, no assistant event) does not void by this rule. | `model.observed` |
| `isolation` | Any entry in `isolation.checks.voids`; or `isolation.checks` is null on a finished record (the finish step never ran); or `isolation.testDefault` is true (no isolation at all); or `isolation.preflightOk` is false. | `isolation.checks.voids`, `isolation.checks`, `isolation.testDefault`, `isolation.preflightOk`, `status` |
| `harness_failure` | `status` is not `finished`; or `outcome.harnessError`; or `outcome.endReason` is `harness_error`; or `harnessError` is set; or a verification has `harnessFault`; or `isolation.checks.error` is set; or a transcript file named by an invocation is missing. | `status`, `outcome.harnessError`, `outcome.endReason`, `harnessError`, `verifications[].harnessFault`, `isolation.checks.error`, transcript files |

The per-tool void table counts every record (latest and previous) of the scheduled attempts, sentinels excluded, with a count per rule.

## Sentinel flags (§6)

`analyseSentinels`. A sentinel's cost is `outcome.costUsd` of its latest non-void record: its total cost, pass or not. The median is over every such sentinel. A session is flagged if its opening or closing sentinel costs less than half the median or more than twice it (strictly). It is also flagged if a sentinel is missing, still void or has no cost. A scheduled attempt belongs to session s if its latest record's `startedAt` is at or after the earliest `startedAt` in the opening sentinel's folder (voided tries included) and at or before the closing sentinel's `startedAt`. Attempts that fall in no session are listed.

## Primary outcome (§8)

`costToPass(attempt)`: `outcome.costToPass` if `outcome.passed` is true and `outcome.costToPass` is not null; otherwise Infinity (never passed). The harness sets `costToPass` only when the attempt passed and every invocation reported a cost, as §8 requires. Only the latest record of each scheduled slot is analysed, and only when it is not void.

## Tests (§9)

`stratifiedPermutationTest`, called by `analyze` once for each comparator. For TypeORM against one comparator:

- Within each task, the 5 TypeORM and 5 comparator costs are pooled and ranked from 1 (cheapest). Ties share the mean of their ranks (mid-ranks). Never-pass is Infinity, so it ranks after every pass and never-passes tie with each other.
- The statistic is the sum over the five tasks of TypeORM's rank sum. Large means TypeORM costs more.
- Under the null hypothesis the tool labels are exchangeable within a task. p is the share of relabellings, within each task independently, whose statistic is at least the observed one (one-sided).
- **Exact enumeration** is used: each task has C(10, 5) = 252 relabellings; the five task distributions are enumerated and convolved, so all 252⁵ ≈ 1.0 × 10¹² relabellings are counted exactly. Doubled mid-ranks are whole numbers, so no rounding enters. If a task ever had more than 1,000,000 relabellings (impossible with 5 + 5), the code would instead use 100,000 random relabellings from seed 20230024 and p = (1 + hits) / (1 + 100,000). The report prints which method ran.
- Significant means p ≤ 0.05. No correction.

## Effect size (§9)

`taskRatio`, `headlineOf`, `medianRatio`.

- For each task: TypeORM's median cost to pass over the median of the 15 comparator attempts pooled.
- A median of an even count is the mean of the two middle values; if either is Infinity, the median is Infinity.
- Ratio cases: both finite → a/b. TypeORM infinite, comparators finite → Infinity. TypeORM finite, comparators infinite → 0. Both infinite → the task is left out and reported. Comparators' median 0 → Infinity, or left out if TypeORM's is also 0. A cell with no attempts (only possible after a sensitivity removal) → left out and reported.
- Headline: the median of the task ratios that were not left out. Infinity sorts last. If every task is left out there is no headline.

## Bootstrap interval (§9)

`bootstrapHeadline`. 10,000 resamples, seed 20230023. In each resample, every (tool, task) cell is replaced by as many draws, with replacement, from that same cell as it holds. Draw order: resample, task 1 to 5, tool in the order Prisma, Drizzle ORM, Kysely, TypeORM, attempt. The headline is recomputed with the same rules, including leaving out tasks where both medians are infinite.

- An infinite headline is an ordinary value that sorts last.
- A resample in which every task is left out has no headline. It is counted as Infinity, because it cannot rule out a large gap. The report gives both counts.
- The interval ends are the inverse empirical distribution at 2.5% and 97.5%, without interpolation: with 10,000 sorted values, the 250th and the 9,750th.

## Verdict (§9)

`decideVerdict`, applied in the table's order:

| Verdict | Condition in code |
|---|---|
| Large gap | all three p ≤ 0.05 **and** headline ≥ 1.5 |
| No large gap | upper end of the interval < 1.5 |
| Inconclusive | anything else |

Large gap is checked first. If both of its conditions hold while the upper end is also below 1.5 (a percentile interval need not contain the headline), the verdict is Large gap and the report says so. When the verdict is No large gap and all three tests are significant, the report adds that there is a smaller gap and gives the headline. No headline (every task left out) can never be Large gap.

## Sensitivity analyses (§9)

`runStudy`. Each runs the same `analyze` on a changed data set and is printed beside the main result with the verdict that data would give. The main verdict is computed first, from the main data set only; nothing in a sensitivity analysis feeds back into it (a unit test checks this).

1. **Every void counted as a non-pass.** Every scheduled slot that has any void record, latest or previous, counts as never passing, whatever its re-run did.
2. **Flagged sessions removed.** Attempts whose latest record started in a flagged session are removed. Cells may then hold fewer than 5 attempts; the tests and bootstrap work on unequal cells.
3. **A task found defective after the freeze removed.** Only if the operator names it with `--defective-task N`. If none is named, the report says this analysis was not run.
4. **Unaided cost only.** `unaidedCost`: the first invocation's `costUsd` if `outcome.unaided` is `pass`, otherwise never-pass.

## Descriptive tables and the plot (§9)

`describe`. Per tool and task, and per tool over all tasks: attempts, unaided passes, recovered passes, never passed, median cost to pass among passers, median total cost (`outcome.costUsd`), medians of input, output and cache-read tokens (summed over models in `totals.tokensByModel`), median agent wall time (`totals.agentWallMs`), median model responses, web searches and fetches (`totals.webSearches`, `totals.webFetches`), attempts with any web use, voids in the slot. Installed tool versions come from `installedVersions.dependencies` (or `devDependencies`) for the packages in `TOOL_PACKAGES`. No test, no ranking.

`attemptsSvg`: one panel per task, one column per tool, one mark per attempt. Filled circle: cost to pass on a log scale. Cross in the top band: never passed. Hollow square in the bottom band: a void attempt. No composite score.

## Checks printed with every report

Missing slots, void latest records, records still running, slots re-run although the earlier record was not void, attempts outside the schedule, attempts outside every session, run-order deviations (a slot whose first record started before the previous slot's), and paths that do not fit the run-log layout.

## Choices the design does not make

Each is implemented as written here. The alternative is given so that it can be settled before the freeze.

1. **Sentinel storage and session boundaries.** The design does not say where sentinels are written or how a session is delimited. Here: sentinel k at `drizzle/task1/rep<1000+k>`; session s opens with sentinel 2s−1 and closes with 2s. Alternative: a separate session log written by the operator.
2. **Sentinel cost.** "Sentinel's cost" is read as `outcome.costUsd` (total cost, pass or not). Alternative: cost to pass, which would make a failing sentinel infinite and always flag its session.
3. **Missing, void or costless sentinel.** The design only covers cost out of range. Here the session is flagged. Alternative: not flagged, only listed.
4. **"Significant".** Read as p ≤ 0.05. Alternative: p < 0.05. With exact p-values the difference matters only if p is exactly 0.05.
5. **Stratified statistic.** The plain sum of within-task rank sums. Alternative: van Elteren weights (each task's rank sum divided by its size + 1). With 5 + 5 in every task the two give the same p; they differ only after a sensitivity analysis removes attempts.
6. **Both verdict rows true.** The table does not say what happens if the tests are significant and the headline is at least 1.5 while the interval's upper end is below 1.5. Here the first row wins. Alternative: Inconclusive.
7. **Bootstrap resamples with no headline.** Counted as Infinity. Alternative: dropped from the percentile calculation.
8. **Percentile definition.** Inverse empirical distribution, no interpolation. Alternative: linear interpolation between order statistics; with 10,000 resamples the two differ very little.
9. **Ratio when one median is infinite.** Infinity (TypeORM infinite) or 0 (comparators infinite), as the design implies. 0/0 and empty cells are left out like the both-infinite case.
10. **Voids as non-passes.** A slot with any void counts as never passing. Alternative: add each void as an extra never-pass attempt beside the re-run, giving more than 5 attempts in some cells.
11. **Service-error rule.** Only result events with `isError` true are read, and only by the fixed patterns above. An invocation that ends with no result event (`killed`, or `error` with no result) is not a service error under this rule; it ends as a non-pass unless another rule voids it. Alternative: also search the transcript for API error events, or void every `agent_killed`.
12. **Silence rule.** Every transcript line counts as an event, harness lines included, and a gap must be strictly more than 5 minutes. A missing transcript file is a harness failure. Alternative: count only agent events.
13. **Main model.** The attempt-level `model.observed`. Alternative: void if any single invocation's `mainModel` differs. A dated id of the pinned model is accepted.
14. **Isolation not applied.** `testDefault` true, `preflightOk` false, or no checks on a finished record are voids. The design lists only failing checks.
15. **Records still running.** Treated as a harness failure (void), as `RUN_LOG_FORMAT.md` says such a record belongs to a crashed attempt.
16. **End reasons that are not voids.** `missing_cost`, `no_session` and `agent_killed` are non-passes unless a void rule fires. `no_session` (no session id to resume) may be a harness problem rather than the agent's; the design does not say.
17. **Unaided sensitivity.** Uses the first invocation's own `costUsd`, not the attempt total.
18. **Run order check.** Reported as a deviation list only; it does not void anything.

## Simulation

`cli/scripts/analysis/output/simulation.md` (every count in `simulation.json`). It runs the real `analyze` on 1,000 simulated studies per setting, with seeds fixed per setting. Each attempt never passes with a fixed probability (the same for every tool); otherwise its cost is lognormal with within-cell log-SD σ. Comparators sit at 1/spread, 1 and spread times a base cost; TypeORM at the true ratio times it.

In the main family (10% non-passes, comparators 1.1 times apart, task effects 0.7 to 1.4):

- True ratio 1.9: Inconclusive in 0.1%, 1.0% and 11.4% of studies at σ 0.10, 0.25 and 0.40; 34.6% at σ 0.55.
- True ratio 1.5: Large gap in 45%, 46%, 35% and 23%; Inconclusive in the rest, almost all (No large gap below 1%).
- True ratio 1.0: No large gap in 99.2%, 94.4%, 65.1% and 33.2%. A false Large gap in 0.0% to 0.2% of studies, across all three families.

More non-passes and wider comparator spread (family C) make every verdict less decisive; none (family B) more decisive.

These agree with the rough figures in `docs/DESIGN.md` §9 at low to moderate noise (σ up to about 0.40) and not at σ 0.55, where "inconclusive" at ratio 1.9 is about 1 in 3 and "no large gap" with no gap is about 3 in 10, below the quoted "4 to 9 in 10".
