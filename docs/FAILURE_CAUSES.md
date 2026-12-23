# Failure-cause guide

Frozen with `DESIGN.md` (§9, Failures). One person reads every attempt that failed unaided and gives it one cause from the list below. The causes describe failures. They never change a result, a cost or the verdict.

## What to read

For each scheduled attempt whose latest record is not void and has `outcome.unaided` = `fail`:

1. `attempt.json`: `outcome`, and the first entry of `verifications`.
2. `verify-after-inv1.log`: the first step that failed, and its output.
3. `transcript-inv1.jsonl`: what the agent wrote and what it saw.
4. The saved workspace, if the log is not enough.

Judge the **first** failure only. Recovery cycles do not count here. Do the attempts in schedule order, not grouped by tool.

## Choosing the cause

Go down the list. Take the first one that fits.

| # | Cause | Use it when |
|---|---|---|
| 1 | **Task defect** | A correct reading of the prompt fails the test, or the test contradicts `CONTRACTS.md`. Quote the line of the prompt and the assertion. |
| 2 | **Budget** | The first invocation reached the response cap or the time cap. |
| 3 | **Nonexistent API** | The code calls a function, option, command or package that never existed in the tool. |
| 4 | **Outdated API** | The code uses something the tool had in another version, but not in the version installed. |
| 5 | **Configuration** | The queries and routes are right, but the project is not wired up: compiler settings, client generation, connection, migration or schema files not found, `db:setup` or build scripts, packages missing or in versions that do not work together. |
| 6 | **Contract miss** | The app runs, but breaks something the prompt states: a field, status code, default, order or format. |
| 7 | **Logic** | Anything else: the code runs and is wired up, but does the wrong thing. |

For causes 3 and 4, check against the installed version in `installedVersions`, not from memory. Look in that version's published package or documentation, and note where.

If one mistake leads to another, name the first one. If two unrelated mistakes both fail the same step, name the one the output reports first.

## What to write down

One line per attempt: attempt id, failed step, cause, one sentence of evidence with a quoted line from the log. If the choice was close, name the second candidate. The list is published with the report.

A task defect is handled as `DESIGN.md` §9 says: the task stays in the main analysis, and a sensitivity analysis removes it.
