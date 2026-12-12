# SIMULATED DATA: end-to-end check of the analysis scripts

Nothing here is a result. Every attempt is a fake record in the run-log format, made by `cli/src/analysis/sim-tree.ts`.
TypeORM's costs were drawn 1.9 times the comparators' on purpose, sentinel 4 was given three times the normal cost so that session 2 is flagged, and about 8% of attempts were given a void (one of each of the six void rules, in turn) so that the session rule re-runs them.

Made from `cli/` with:

```bash
npx tsx scripts/analysis/schedule.ts generate --seed 4242 --out <scratch>/runs/v2
npx tsx scripts/analysis/make-sim-tree.ts --runs <scratch>/runs/v2 --schedule <scratch>/runs/v2/schedule.json --ratio 1.9
npx tsx scripts/analysis/report.ts --runs <scratch>/runs/v2 --schedule <scratch>/runs/v2/schedule.json --out scripts/analysis/output/simulated-e2e --defective-task 3
```

`--defective-task 3` is there only to show the third sensitivity analysis running. The simulated tree itself (3.4 MB) is not committed; the commands rebuild it exactly.
The unaided-only row shows an infinite interval because the simulated attempts pass unaided only about one time in three.
