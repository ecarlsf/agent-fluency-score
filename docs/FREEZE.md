# Freeze record

What was fixed before the first study attempt (`DESIGN.md` §10). The tag `v2-freeze` marks the commit. Its hash is posted on issue #13. Anything changed later is a deviation and is listed in the report.

## In this repository, fixed by the tag

| What | Where |
|---|---|
| Design | `docs/DESIGN.md` |
| Contracts, prompts, seed data | `docs/CONTRACTS.md`, `cli/src/harness/prompt.ts` and the task definitions it uses, `orm-starter-app/seed-data.json` |
| Harness and runner | `cli/src/harness/`, `cli/src/study/` |
| Isolation, allowlists, cleaning of failure output | `cli/src/isolation/` |
| Rules for voids, sentinels, sessions and analysis | `cli/src/analysis/`, `cli/scripts/analysis/`, `docs/ANALYSIS.md` |
| Simulation | `cli/scripts/analysis/output/simulation.md` |
| Failure-cause guide | `docs/FAILURE_CAUSES.md` |
| Run order | `runs/v2/schedule.json` |

**Seed: 20261222.** It is the date of the freeze, written as a number. That rule was set before the order was generated, and one order was generated.

## Private until the runs are done

| What | Value |
|---|---|
| SHA-256 of the test suites (31 files) | `53b03abf4c60c71a6a73b21ed2a4ce8b870623842bd799c50e0cba3158d9e04a` |
| Commit of the private repository | `a104355560f485387565dfccf62d091650db92fb` |

The hash covers every file under the tests folder, in byte order of path: the path, a zero byte, the length, a zero byte, then the contents. The script that computes it is published with the tests.

## Versions

| What | Version |
|---|---|
| Agent | Claude Code 2.1.323, `claude-opus-5-5`, effort `high` |
| Agent and verification image | `afs-iso-agent:2.1.323`, `sha256:3bd602bc68a39911f63a6c5058166f5841cc123aebdb149d38f422f08e9dcb41`, arm64, Debian 12 |
| Node and npm in the image | 22.24.0, 10.9.9 |
| Node on the host (harness and tests) | 25.5.0 |
| Database | PostgreSQL 14.15, `postgres:14.15-bookworm@sha256:2a453914efff6156786247b2399e6f9f18d7fc37e1ca5574a23aba172cf37d3e` |
| Starter app | tree `e4223aac10225d9ab017d458d4d36c4b44282675` |

## What npm served on 2026-12-22

Not pinned (`DESIGN.md` §3). These are the `latest` tags on that day. Each attempt records what it installed.

| Package | `latest` |
|---|---|
| `prisma` | 8.0.0-rc.46 (a release candidate; the `next` tag was 8.0.1) |
| `@prisma/client` | 7.10.1 |
| `drizzle-orm`, `drizzle-kit` | 0.45.4, 0.31.11 |
| `kysely` | 0.29.10 |
| `typeorm` | 1.1.4 |
| `pg` | 8.23.1 |

## Checked before the freeze

- **Every tool can pass in the container.** One finished app per tool went through the real attempt path for all five tasks, with a stub in place of the agent: 20 of 20 passed, no voids (`cli/scripts/isolation/prove-reference-apps.ts`). The apps install from their own lockfiles, so this does not test the versions npm serves today.
- **The runner works with the real agent.** It ran a session on Drizzle from opening to closing sentinel, and recovered from a crash. Stopping on a usage limit, on a harness error and after two voids in a row is covered by unit tests only.
- **TypeORM, Prisma and Kysely have not been run with the real agent.** The first such attempt is in the study.
- All unit and container tests pass.
