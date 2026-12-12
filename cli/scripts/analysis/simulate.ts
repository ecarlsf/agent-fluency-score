/**
 * Simulation of the test and verdict rule (docs/DESIGN.md §9). Runs the real analysis code (analyze) on simulated
 * attempts. Run from cli/:
 *
 *   npx tsx scripts/analysis/simulate.ts --out scripts/analysis/output [--runs 1000] [--jobs 8]
 *
 * Each cell has its own seed (SIM_SEED + cell index), so the result does not depend on how many jobs run at once.
 * Writes simulation.json (every count) and simulation.md (the tables).
 */
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { BOOTSTRAP_RESAMPLES } from "../../src/analysis/constants.js";
import { simulateCell, type SimAssumptions, type SimCellResult } from "../../src/analysis/simulate.js";
import { parseArgs, die } from "./args.js";

const SIM_SEED = 9_230_000;
const RATIOS = [1.0, 1.25, 1.5, 1.9];
const SIGMAS = [0.1, 0.25, 0.4, 0.55];
const TASK_EFFECT = [0.7, 0.9, 1.0, 1.2, 1.4];
const FLAT = [1, 1, 1, 1, 1];

/** Scenario families. A: the main one. B: no failures, no spread, no task effect. C: more failures, wider spread. */
const FAMILIES: { name: string; label: string; nonPass: number; spread: number; taskEffect: number[] }[] = [
  { name: "A", label: "non-pass 10%, comparators ×1.10 apart, task effects 0.7–1.4", nonPass: 0.1, spread: 1.1, taskEffect: TASK_EFFECT },
  { name: "B", label: "no non-passes, comparators identical, no task effect", nonPass: 0, spread: 1.0, taskEffect: FLAT },
  { name: "C", label: "non-pass 20%, comparators ×1.25 apart, task effects 0.7–1.4", nonPass: 0.2, spread: 1.25, taskEffect: TASK_EFFECT },
];

function cells(): { family: string; a: SimAssumptions }[] {
  const out: { family: string; a: SimAssumptions }[] = [];
  for (const f of FAMILIES) for (const sigma of SIGMAS) for (const trueRatio of RATIOS) {
    out.push({ family: f.name, a: { trueRatio, sigma, nonPass: f.nonPass, spread: f.spread, taskEffect: f.taskEffect, baseCost: 1.5 } });
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const runs = Number(args.get("runs") ?? 1000);
const all = cells();

if (args.has("cell")) {
  const i = Number(args.get("cell"));
  const r = simulateCell(all[i].a, runs, SIM_SEED + i);
  process.stdout.write(JSON.stringify(r));
} else {
  const out = args.get("out") ?? die("--out <folder> is required");
  const jobs = Number(args.get("jobs") ?? Math.max(1, os.cpus().length - 1));
  const self = fileURLToPath(import.meta.url);
  const results: SimCellResult[] = new Array(all.length);
  let next = 0;
  let done = 0;
  const t0 = Date.now();
  const runOne = (): Promise<void> => {
    if (next >= all.length) return Promise.resolve();
    const i = next++;
    return new Promise<void>((resolve, reject) => {
      const p = spawn(process.execPath, ["--import", "tsx", self, "--cell", String(i), "--runs", String(runs)], { stdio: ["ignore", "pipe", "inherit"] });
      let buf = "";
      p.stdout.on("data", (d) => (buf += d));
      p.on("exit", (code) => {
        if (code !== 0) return reject(new Error(`cell ${i} exited ${code}`));
        results[i] = JSON.parse(buf);
        done++;
        process.stderr.write(`cell ${i + 1}/${all.length} done (${Math.round((Date.now() - t0) / 1000)} s)\n`);
        resolve();
      });
    }).then(runOne);
  };
  await Promise.all(Array.from({ length: Math.min(jobs, all.length) }, runOne));

  const pct = (n: number) => `${((100 * n) / runs).toFixed(1)}%`;
  const L: string[] = [
    `# Simulation of the test and verdict rule`,
    ``,
    `Made by \`cli/scripts/analysis/simulate.ts\` with the real analysis code (\`cli/src/analysis/analysis.ts\`): exact stratified permutation tests, ${BOOTSTRAP_RESAMPLES} bootstrap resamples per run, the verdict table of docs/DESIGN.md §9.`,
    `${runs} simulated studies per cell. Cell i uses seed ${SIM_SEED} + i.`,
    ``,
    `Model: each attempt never passes with the given probability (the same for every tool); otherwise its cost is lognormal, cost = $1.50 × task effect × tool scale × exp(σZ). Tool scale: Prisma 1/spread, Drizzle ORM 1, Kysely spread, TypeORM the true ratio. 5 tasks × 4 tools × 5 repetitions = 100 attempts per study.`,
    ``,
  ];
  for (const f of FAMILIES) {
    L.push(`## Family ${f.name}: ${f.label}`, ``, `| σ (log cost) | True ratio | Large gap | No large gap | Inconclusive | All 3 tests significant | Median headline |`, `|---:|---:|---:|---:|---:|---:|---:|`);
    all.forEach((c, i) => {
      if (c.family !== f.name) return;
      const r = results[i];
      L.push(`| ${c.a.sigma.toFixed(2)} | ${c.a.trueRatio.toFixed(2)} | ${pct(r.counts["Large gap"])} | ${pct(r.counts["No large gap"])} | ${pct(r.counts.Inconclusive)} | ${pct(r.allSignificant)} | ${r.medianHeadline.toFixed(3)} |`);
    });
    L.push(``);
  }
  L.push(`False "Large gap" rate at true ratio 1.0:`, ``);
  all.forEach((c, i) => { if (c.a.trueRatio === 1.0) L.push(`- Family ${c.family}, σ ${c.a.sigma.toFixed(2)}: ${pct(results[i].counts["Large gap"])}`); });
  L.push(``);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "simulation.json"), JSON.stringify({ runsPerCell: runs, seedBase: SIM_SEED, bootstrapResamples: BOOTSTRAP_RESAMPLES, families: FAMILIES, cells: all.map((c, i) => ({ family: c.family, ...results[i] })) }, null, 2) + "\n");
  fs.writeFileSync(path.join(out, "simulation.md"), L.join("\n"));
  console.log(`Wrote ${path.join(out, "simulation.json")} and simulation.md in ${Math.round((Date.now() - t0) / 1000)} s`);
}
