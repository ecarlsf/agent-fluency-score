# TypeORM cost study: analysis report

## Verdict: Large gap

- All three tests significant (p ≤ 0.05): yes
- Headline ratio: 2.066 (at least 1.5)
- 95% bootstrap interval: [1.308, 2.245]; upper end not below 1.5

Rule (docs/DESIGN.md §9, as amended): Large gap if all three tests are significant, the headline ratio is 1.5 or more and the interval's upper end is 1.5 or more; No large gap if the interval's upper end is below 1.5; otherwise Inconclusive.

## Tests

Stratified by task. Within each task, TypeORM's and the comparator's attempts are ranked together (mid-ranks; never-pass ranks last). Statistic: sum over tasks of TypeORM's rank sum.

| TypeORM vs | Rank-sum statistic | p (one-sided) | Method | Relabellings | Significant at 0.05 |
|---|---:|---:|---|---:|---|
| Prisma | 184.5 | 1.43e-6 | exact | 1.016e+12 | yes |
| Drizzle ORM | 178 | 4.71e-5 | exact | 1.016e+12 | yes |
| Kysely | 169 | 0.0016 | exact | 1.016e+12 | yes |

## Effect size

| Task | TypeORM median cost to pass | Pooled comparators' median | Ratio | Note |
|---:|---:|---:|---:|---|
| 1 | $1.79 | $1.02 | 1.748 |  |
| 2 | $2.62 | $1.09 | 2.399 |  |
| 3 | $2.39 | $1.90 | 1.259 |  |
| 4 | $3.13 | $1.45 | 2.152 |  |
| 5 | $4.37 | $2.12 | 2.066 |  |

Headline (median of the task ratios kept): **2.066**. Interval: [1.308, 2.245], 10000 resamples, seed 20230023; 0 resamples had an infinite headline, 0 had none (counted as infinite).

## Sensitivity analyses

Fixed in advance. None of them can change the verdict above.

| Analysis | n | p vs Prisma | p vs Drizzle ORM | p vs Kysely | Headline | Interval | Verdict this data would give |
|---|---:|---:|---:|---:|---:|---|---|
| **Main analysis** | 100 | 1.43e-6 | 4.71e-5 | 0.0016 | 2.066 | [1.308, 2.245] | Large gap |
| Every void counted as a non-pass: a slot that had any void attempt is counted as never passing, whatever its re-run did. | 100 | 0.0008 | 3.40e-5 | 0.0016 | 2.066 | [1.234, 2.317] | Large gap |
| Attempts run in a flagged session removed (sessions flagged: 2). | 75 | 0.0001 | 0.0010 | 0.0120 | 2.112 | [1.246, 2.277] | Large gap |
| Task(s) 3 removed as defective. | 80 | 8.18e-5 | 4.49e-6 | 0.0001 | 2.109 | [1.493, 2.397] | Large gap |
| Unaided cost only: the first invocation's cost if it passed unaided, otherwise never-pass. | 100 | 0.6479 | 0.4382 | 0.2654 | 0.000 | [0.000, ∞] | Inconclusive |

## Voids

Attempts run for the scheduled slots, sentinels excluded. A void attempt is counted once per rule it breaks, so the rule columns can add up to more than the void count.

| Tool | Attempts | Void | service_error | silence | wrong_model | isolation | harness_failure | invocation_fault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Prisma | 29 | 4 | 0 | 1 | 0 | 1 | 1 | 1 |
| Drizzle ORM | 25 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Kysely | 25 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| TypeORM | 26 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |

| Attempt | Sentinel | Latest | Reasons |
|---|---|---|---|
| drizzle-t1-r1005-20270202T204335Z-718fc5 | yes | no | wrong_model: attempt main model claude-sonnet-5-5, pinned claude-opus-5-5; wrong_model: invocation 1 main model claude-sonnet-5-5, pinned claude-opus-5-5; wrong_model: invocation 2 main model claude-sonnet-5-5, pinned claude-opus-5-5; wrong_model: invocation 3 main model claude-sonnet-5-5, pinned claude-opus-5-5 |
| prisma-t1-r1-20270201T192714Z-725c1d |  | no | silence: invocation 1: 429 s with no transcript line while open |
| prisma-t1-r4-20270203T150657Z-7bba72 |  | no | isolation: agent configuration changed outside the allowlist |
| prisma-t1-r5-20270203T165652Z-7c2749 |  | no | harness_failure: outcome.harnessError is true |
| prisma-t3-r5-20270203T173537Z-7c4383 |  | no | invocation_fault: invocation 2 ended killed with no result event and no cap |
| typeorm-t2-r1-20270201T181214Z-721954 |  | no | service_error: invocation 1: result is an error matching /overloaded/i |

## Sentinels and sessions

Median sentinel cost $0.99; a session is flagged below $0.49 or above $1.97.

| Session | Opening sentinel | Closing sentinel | Attempts | Flagged | Reasons |
|---:|---:|---:|---:|---|---|
| 1 | $0.92 | $1.34 | 23 | no |  |
| 2 | $1.46 | $3.12 | 25 | yes | closing sentinel 4 cost 3.1242 is above twice the median (1.9727) |
| 3 | $1.04 | $0.77 | 25 | no |  |
| 4 | $0.89 | $1.09 | 22 | no |  |
| 5 | $0.94 | $0.66 | 5 | no |  |

Flagged sessions: 2.

## Descriptive tables

No test and no ranking. Costs in US dollars. Tokens summed over models, per attempt. "Web" counts attempts with any search or fetch.

| Tool | Task | n | Unaided pass | Recovered pass | Never | Median cost to pass (passers) | Median total cost | Median input tok | Median output tok | Median cache-read tok | Median agent min | Median responses | Searches | Fetches | Web | Voids |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prisma | 1 | 5 | 1 | 3 | 1 | $1.04 | $1.05 | 422 | 1054 | 63252 | 10.5 | 21 | 4 | 3 | 4 | 3 |
| Prisma | 2 | 5 | 2 | 3 | 0 | $0.96 | $0.96 | 385 | 960 | 57600 | 9.6 | 19 | 7 | 3 | 5 | 0 |
| Prisma | 3 | 5 | 1 | 4 | 0 | $1.41 | $1.41 | 564 | 1409 | 84546 | 14.1 | 28 | 2 | 1 | 2 | 1 |
| Prisma | 4 | 5 | 2 | 3 | 0 | $1.29 | $1.29 | 515 | 1288 | 77334 | 12.9 | 26 | 0 | 2 | 2 | 0 |
| Prisma | 5 | 5 | 0 | 4 | 1 | $2.20 | $2.51 | 1003 | 2506 | 150336 | 25.1 | 50 | 7 | 4 | 5 | 0 |
| Prisma | all | 25 | 6 | 17 | 2 | $1.29 | $1.29 | 515 | 1288 | 77334 | 12.9 | 26 | 20 | 13 | 18 | 4 |
| Drizzle ORM | 1 | 5 | 3 | 2 | 0 | $0.66 | $0.66 | 262 | 659 | 39486 | 6.6 | 15 | 8 | 1 | 5 | 0 |
| Drizzle ORM | 2 | 5 | 1 | 3 | 1 | $1.24 | $1.26 | 503 | 1257 | 75402 | 12.6 | 26 | 3 | 1 | 3 | 0 |
| Drizzle ORM | 3 | 5 | 0 | 3 | 2 | $1.90 | $1.90 | 760 | 1902 | 114102 | 19.0 | 38 | 2 | 1 | 2 | 0 |
| Drizzle ORM | 4 | 5 | 1 | 4 | 0 | $1.78 | $1.78 | 710 | 1776 | 106518 | 17.8 | 36 | 2 | 4 | 4 | 0 |
| Drizzle ORM | 5 | 5 | 2 | 3 | 0 | $2.02 | $2.02 | 810 | 2024 | 121416 | 20.2 | 40 | 4 | 4 | 5 | 0 |
| Drizzle ORM | all | 25 | 7 | 15 | 3 | $1.56 | $1.66 | 666 | 1663 | 99780 | 16.6 | 33 | 19 | 11 | 19 | 0 |
| Kysely | 1 | 5 | 2 | 2 | 1 | $1.06 | $1.04 | 413 | 1037 | 62142 | 10.4 | 23 | 5 | 2 | 4 | 0 |
| Kysely | 2 | 5 | 3 | 2 | 0 | $1.09 | $1.09 | 437 | 1093 | 65568 | 10.9 | 22 | 5 | 1 | 4 | 0 |
| Kysely | 3 | 5 | 0 | 4 | 1 | $2.45 | $2.38 | 952 | 2379 | 142734 | 23.8 | 47 | 4 | 3 | 4 | 0 |
| Kysely | 4 | 5 | 3 | 1 | 1 | $1.42 | $1.60 | 641 | 1603 | 96156 | 16.0 | 32 | 8 | 2 | 5 | 0 |
| Kysely | 5 | 5 | 1 | 4 | 0 | $2.12 | $2.12 | 847 | 2117 | 126984 | 21.2 | 42 | 7 | 4 | 5 | 0 |
| Kysely | all | 25 | 9 | 13 | 3 | $1.29 | $1.31 | 523 | 1306 | 78366 | 13.1 | 26 | 29 | 12 | 22 | 0 |
| TypeORM | 1 | 5 | 3 | 2 | 0 | $1.79 | $1.79 | 715 | 1791 | 107412 | 17.9 | 35 | 5 | 2 | 4 | 0 |
| TypeORM | 2 | 5 | 1 | 4 | 0 | $2.62 | $2.62 | 1049 | 2622 | 157320 | 26.2 | 53 | 3 | 4 | 5 | 1 |
| TypeORM | 3 | 5 | 2 | 3 | 0 | $2.39 | $2.39 | 958 | 2395 | 143688 | 23.9 | 48 | 5 | 4 | 5 | 0 |
| TypeORM | 4 | 5 | 1 | 4 | 0 | $3.13 | $3.13 | 1252 | 3128 | 187710 | 31.3 | 62 | 4 | 3 | 4 | 0 |
| TypeORM | 5 | 5 | 2 | 2 | 1 | $3.43 | $2.49 | 998 | 2495 | 149682 | 24.9 | 50 | 4 | 1 | 4 | 0 |
| TypeORM | all | 25 | 9 | 15 | 1 | $2.37 | $2.34 | 936 | 2340 | 140412 | 23.4 | 47 | 21 | 14 | 22 | 1 |

### Installed tool versions

| Tool | Package | Versions (attempts) |
|---|---|---|
| Prisma | @prisma/client | 1.0.0 (25) |
| Prisma | prisma | 1.0.0 (25) |
| Drizzle ORM | drizzle-orm | 1.0.0 (25) |
| Drizzle ORM | drizzle-kit | 1.0.0 (25) |
| Kysely | kysely | 1.0.0 (25) |
| TypeORM | typeorm | 0.3.20 (25) |

## Every attempt

![every attempt](attempts.svg)

| Slot | Block | Tool | Task | Rep | Session | Voids before | Cost to pass |
|---:|---:|---|---:|---:|---:|---:|---:|
| 1 | 1 | Kysely | 1 | 1 | 1 | 0 | $0.76 |
| 2 | 1 | Drizzle ORM | 1 | 1 | 1 | 0 | $0.66 |
| 3 | 1 | TypeORM | 1 | 1 | 1 | 0 | $1.13 |
| 4 | 1 | TypeORM | 3 | 1 | 1 | 0 | $2.39 |
| 5 | 1 | Kysely | 2 | 1 | 1 | 0 | $1.09 |
| 6 | 1 | TypeORM | 5 | 1 | 1 | 0 | $2.49 |
| 7 | 1 | Kysely | 4 | 1 | 1 | 0 | never |
| 8 | 1 | TypeORM | 4 | 1 | 1 | 0 | $3.13 |
| 9 | 1 | Prisma | 4 | 1 | 1 | 0 | $1.29 |
| 10 | 1 | Prisma | 2 | 1 | 1 | 0 | $2.02 |
| 11 | 1 | Drizzle ORM | 2 | 1 | 1 | 0 | $1.66 |
| 12 | 1 | TypeORM | 2 | 1 | 1 | 1 | $2.04 |
| 13 | 1 | Kysely | 5 | 1 | 1 | 0 | $1.40 |
| 14 | 1 | Drizzle ORM | 4 | 1 | 1 | 0 | $1.09 |
| 15 | 1 | Prisma | 1 | 1 | 1 | 1 | $1.02 |
| 16 | 1 | Drizzle ORM | 3 | 1 | 1 | 0 | never |
| 17 | 1 | Kysely | 3 | 1 | 1 | 0 | $2.53 |
| 18 | 1 | Drizzle ORM | 5 | 1 | 1 | 0 | $2.35 |
| 19 | 1 | Prisma | 3 | 1 | 1 | 0 | $1.20 |
| 20 | 1 | Prisma | 5 | 1 | 1 | 0 | $1.32 |
| 21 | 2 | Prisma | 4 | 2 | 1 | 0 | $1.44 |
| 22 | 2 | TypeORM | 2 | 2 | 1 | 0 | $2.89 |
| 23 | 2 | TypeORM | 4 | 2 | 1 | 0 | $2.32 |
| 24 | 2 | TypeORM | 3 | 2 | 2 | 0 | $2.09 |
| 25 | 2 | Kysely | 4 | 2 | 2 | 0 | $1.60 |
| 26 | 2 | Drizzle ORM | 5 | 2 | 2 | 0 | $0.93 |
| 27 | 2 | Kysely | 3 | 2 | 2 | 0 | never |
| 28 | 2 | Prisma | 2 | 2 | 2 | 0 | $1.00 |
| 29 | 2 | Prisma | 1 | 2 | 2 | 0 | $0.95 |
| 30 | 2 | Drizzle ORM | 1 | 2 | 2 | 0 | $1.69 |
| 31 | 2 | Prisma | 3 | 2 | 2 | 0 | $1.75 |
| 32 | 2 | Drizzle ORM | 3 | 2 | 2 | 0 | $0.79 |
| 33 | 2 | Prisma | 5 | 2 | 2 | 0 | $3.11 |
| 34 | 2 | Drizzle ORM | 4 | 2 | 2 | 0 | $1.45 |
| 35 | 2 | Kysely | 1 | 2 | 2 | 0 | $0.85 |
| 36 | 2 | TypeORM | 5 | 2 | 2 | 0 | never |
| 37 | 2 | Drizzle ORM | 2 | 2 | 2 | 0 | $0.93 |
| 38 | 2 | Kysely | 5 | 2 | 2 | 0 | $2.15 |
| 39 | 2 | Kysely | 2 | 2 | 2 | 0 | $0.74 |
| 40 | 2 | TypeORM | 1 | 2 | 2 | 0 | $2.05 |
| 41 | 3 | Prisma | 4 | 3 | 2 | 0 | $1.88 |
| 42 | 3 | Kysely | 2 | 3 | 2 | 0 | $0.88 |
| 43 | 3 | Drizzle ORM | 3 | 3 | 2 | 0 | $1.90 |
| 44 | 3 | Prisma | 2 | 3 | 2 | 0 | $0.96 |
| 45 | 3 | TypeORM | 4 | 3 | 2 | 0 | $2.32 |
| 46 | 3 | Prisma | 1 | 3 | 2 | 0 | $1.05 |
| 47 | 3 | Kysely | 4 | 3 | 2 | 0 | $1.23 |
| 48 | 3 | TypeORM | 5 | 3 | 2 | 0 | $2.34 |
| 49 | 3 | Drizzle ORM | 1 | 3 | 3 | 0 | $0.83 |
| 50 | 3 | TypeORM | 1 | 3 | 3 | 0 | $1.58 |
| 51 | 3 | Prisma | 3 | 3 | 3 | 0 | $1.41 |
| 52 | 3 | TypeORM | 2 | 3 | 3 | 0 | $2.62 |
| 53 | 3 | Kysely | 3 | 3 | 3 | 0 | $1.31 |
| 54 | 3 | Prisma | 5 | 3 | 3 | 0 | never |
| 55 | 3 | Drizzle ORM | 5 | 3 | 3 | 0 | $2.20 |
| 56 | 3 | Kysely | 1 | 3 | 3 | 0 | never |
| 57 | 3 | TypeORM | 3 | 3 | 3 | 0 | $3.42 |
| 58 | 3 | Drizzle ORM | 2 | 3 | 3 | 0 | never |
| 59 | 3 | Drizzle ORM | 4 | 3 | 3 | 0 | $1.92 |
| 60 | 3 | Kysely | 5 | 3 | 3 | 0 | $1.64 |
| 61 | 4 | Prisma | 4 | 4 | 3 | 0 | $1.08 |
| 62 | 4 | Drizzle ORM | 2 | 4 | 3 | 0 | $1.26 |
| 63 | 4 | TypeORM | 1 | 4 | 3 | 0 | $1.79 |
| 64 | 4 | TypeORM | 2 | 4 | 3 | 0 | $2.76 |
| 65 | 4 | TypeORM | 4 | 4 | 3 | 0 | $3.48 |
| 66 | 4 | Drizzle ORM | 5 | 4 | 3 | 0 | $2.02 |
| 67 | 4 | TypeORM | 5 | 4 | 3 | 0 | $4.51 |
| 68 | 4 | Kysely | 3 | 4 | 3 | 0 | $2.66 |
| 69 | 4 | Kysely | 1 | 4 | 3 | 0 | $1.27 |
| 70 | 4 | TypeORM | 3 | 4 | 3 | 0 | $2.51 |
| 71 | 4 | Drizzle ORM | 3 | 4 | 3 | 0 | $2.37 |
| 72 | 4 | Prisma | 3 | 4 | 3 | 0 | $1.77 |
| 73 | 4 | Drizzle ORM | 1 | 4 | 3 | 0 | $0.58 |
| 74 | 4 | Drizzle ORM | 4 | 4 | 4 | 0 | $2.88 |
| 75 | 4 | Kysely | 4 | 4 | 4 | 0 | $1.12 |
| 76 | 4 | Kysely | 5 | 4 | 4 | 0 | $2.12 |
| 77 | 4 | Prisma | 1 | 4 | 4 | 1 | $1.33 |
| 78 | 4 | Prisma | 2 | 4 | 4 | 0 | $0.63 |
| 79 | 4 | Kysely | 2 | 4 | 4 | 0 | $1.17 |
| 80 | 4 | Prisma | 5 | 4 | 4 | 0 | $2.51 |
| 81 | 5 | Drizzle ORM | 5 | 5 | 4 | 0 | $1.76 |
| 82 | 5 | Prisma | 1 | 5 | 4 | 1 | never |
| 83 | 5 | Prisma | 4 | 5 | 4 | 0 | $0.95 |
| 84 | 5 | Prisma | 3 | 5 | 4 | 1 | $0.87 |
| 85 | 5 | Prisma | 2 | 5 | 4 | 0 | $0.66 |
| 86 | 5 | Kysely | 5 | 5 | 4 | 0 | $4.30 |
| 87 | 5 | Prisma | 5 | 5 | 4 | 0 | $1.89 |
| 88 | 5 | Drizzle ORM | 4 | 5 | 4 | 0 | $1.78 |
| 89 | 5 | TypeORM | 5 | 5 | 4 | 0 | $4.37 |
| 90 | 5 | Kysely | 1 | 5 | 4 | 0 | $1.27 |
| 91 | 5 | Drizzle ORM | 2 | 5 | 4 | 0 | $1.23 |
| 92 | 5 | TypeORM | 1 | 5 | 4 | 0 | $1.79 |
| 93 | 5 | TypeORM | 4 | 5 | 4 | 0 | $3.23 |
| 94 | 5 | Drizzle ORM | 1 | 5 | 4 | 0 | $0.33 |
| 95 | 5 | Kysely | 2 | 5 | 4 | 0 | $1.13 |
| 96 | 5 | Kysely | 3 | 5 | 5 | 0 | $2.38 |
| 97 | 5 | TypeORM | 2 | 5 | 5 | 0 | $1.77 |
| 98 | 5 | Drizzle ORM | 3 | 5 | 5 | 0 | never |
| 99 | 5 | Kysely | 4 | 5 | 5 | 0 | $2.37 |
| 100 | 5 | TypeORM | 3 | 5 | 5 | 0 | $2.00 |

## Checks and deviations

- Schedule seed 4242.
- Missing slots: 0. Latest record void: 0. Running: 0.
- Slots re-run although the earlier record was not void: none.
- Attempts outside the schedule: none.
- Attempts that started outside every session: none.
- Run-order deviations: none.
- Paths ignored (not in the run-log layout): none.
