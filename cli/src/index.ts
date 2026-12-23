#!/usr/bin/env node

import { Command } from "commander";
import chalk from "chalk";
import path from "path";
import { fileURLToPath } from "url";
import { getCategory, listCategories } from "./tasks/index.js";
import { setup, run, scorecard } from "./runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(__dirname, "../..");

const program = new Command();

program
  .name("afs")
  .description("Agent Fluency Score — benchmark tool compatibility with AI coding agents")
  .version("0.1.0");

program
  .command("legacy-setup")
  .description("[v1.0 legacy] Prepare a tool directory for benchmarking")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., auth)")
  .requiredOption("-t, --tool <name>", "tool to benchmark (e.g., clerk)")
  .option("--root <path>", "project root directory", defaultRoot)
  .action(async (opts) => {
    const category = getCategory(opts.category);
    if (!category) {
      console.log(chalk.red(`\n  Unknown category: ${opts.category}`));
      console.log(chalk.dim(`  Available: ${listCategories().join(", ")}\n`));
      process.exit(1);
    }

    if (!category.tools.includes(opts.tool)) {
      console.log(chalk.red(`\n  Unknown tool: ${opts.tool}`));
      console.log(chalk.dim(`  Available for ${opts.category}: ${category.tools.join(", ")}\n`));
      process.exit(1);
    }

    const runsDir = path.join(opts.root, "runs", "v1.0");
    const starterDir = path.join(opts.root, category.starterAppPath || "starter-app");

    await setup(category, opts.tool, runsDir, starterDir);
  });

program
  .command("legacy-run")
  .description("[v1.0 legacy] Run a benchmark interactively")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., auth)")
  .requiredOption("-t, --tool <name>", "tool to benchmark (e.g., clerk)")
  .option("--root <path>", "project root directory", defaultRoot)
  .action(async (opts) => {
    const category = getCategory(opts.category);
    if (!category) {
      console.log(chalk.red(`\n  Unknown category: ${opts.category}`));
      console.log(chalk.dim(`  Available: ${listCategories().join(", ")}\n`));
      process.exit(1);
    }

    if (!category.tools.includes(opts.tool)) {
      console.log(chalk.red(`\n  Unknown tool: ${opts.tool}`));
      console.log(chalk.dim(`  Available for ${opts.category}: ${category.tools.join(", ")}\n`));
      process.exit(1);
    }

    const runsDir = path.join(opts.root, "runs", "v1.0");

    await run(category, opts.tool, runsDir);
  });

program
  .command("legacy-scorecard")
  .description("[v1.0 legacy] Generate comparison scorecard from completed runs")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., auth)")
  .option("--root <path>", "project root directory", defaultRoot)
  .action(async (opts) => {
    const category = getCategory(opts.category);
    if (!category) {
      console.log(chalk.red(`\n  Unknown category: ${opts.category}`));
      console.log(chalk.dim(`  Available: ${listCategories().join(", ")}\n`));
      process.exit(1);
    }

    const runsDir = path.join(opts.root, "runs", "v1.0");
    await scorecard(opts.category, runsDir);
  });

program
  .command("legacy-auto-run")
  .description("[v1.0 legacy] Run a fully automated benchmark (no human intervention)")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., auth)")
  .requiredOption("-t, --tool <name>", "tool to benchmark (e.g., clerk)")
  .option("--root <path>", "project root directory", defaultRoot)
  .option("--force", "replace existing tool directory (preserves .env)", false)
  .option("--runs <number>", "number of independent runs to execute", "1")
  .option("--agent-version <version>", "agent version to record", "latest")
  .action(async (opts) => {
    const { autoRun } = await import("./orchestrator.js");
    const { countCompletedRuns } = await import("./scorecard.js");
    const totalRuns = parseInt(opts.runs, 10);

    if (isNaN(totalRuns) || totalRuns < 1) {
      console.log(chalk.red(`\n  Invalid --runs value: ${opts.runs}. Must be a positive integer.\n`));
      process.exit(1);
    }

    if (totalRuns > 1) {
      // Multi-run mode: count completed runs, execute remaining
      const toolDir = path.join(opts.root, "runs", "v1.0", opts.category, opts.tool);
      const completedRuns = countCompletedRuns(toolDir);
      const remaining = Math.max(0, totalRuns - completedRuns);

      if (remaining === 0) {
        console.log(chalk.green(`All ${totalRuns} runs already completed for ${opts.tool}.`));
        return;
      }

      console.log(chalk.blue(`${completedRuns} completed runs found. Running ${remaining} more to reach ${totalRuns}.`));

      for (let i = 0; i < remaining; i++) {
        console.log(chalk.bold(`\n${"=".repeat(60)}`));
        console.log(chalk.bold(`Run ${completedRuns + i + 1} of ${totalRuns}`));
        console.log(chalk.bold(`${"=".repeat(60)}\n`));
        await autoRun({
          category: opts.category,
          tool: opts.tool,
          root: opts.root,
          force: true,
          agentVersion: opts.agentVersion,
        });
      }
    } else {
      // Single-run mode (original behavior)
      await autoRun({
        category: opts.category,
        tool: opts.tool,
        root: opts.root,
        force: opts.force,
        agentVersion: opts.agentVersion,
      });
    }
  });

program
  .command("legacy-backfill")
  .description("[v1.0 legacy] Backfill metrics from existing cycle logs into benchmark data and scorecard")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., auth)")
  .option("--root <path>", "project root directory", defaultRoot)
  .action(async (opts) => {
    const { backfillMetrics } = await import("./orchestrator.js");
    await backfillMetrics({
      category: opts.category,
      root: opts.root,
    });
  });

program
  .command("aggregate")
  .description("Generate cross-category aggregate report from all runs")
  .option("--root <path>", "project root directory", defaultRoot)
  .action(async (opts) => {
    const fs = await import("fs");
    const { generateAggregateReport } = await import("./scorecard.js");
    const runsDir = path.join(opts.root, "runs", "v1.0");
    const report = generateAggregateReport(runsDir);
    const outPath = path.join(runsDir, "AGGREGATE.md");
    fs.writeFileSync(outPath, report);
    console.log(report);
    console.log(chalk.green(`Written to ${outPath}`));
  });

program
  .command("attempt")
  .description("Run exactly one attempt: one (tool, task, repetition), fresh workspace, database and agent session")
  .requiredOption("-c, --category <name>", "benchmark category (e.g., orm)")
  .requiredOption("-t, --tool <name>", "tool to benchmark (e.g., drizzle)")
  .requiredOption("--task <n>", "task number")
  .requiredOption("--rep <n>", "repetition number")
  .option("--model <id>", "model id to pin (required)")
  .option("--effort <level>", "reasoning effort passed to the agent (low, medium, high, xhigh, max)")
  .option("--max-responses <n>", "cap on model responses per invocation")
  .option("--wall-clock-minutes <n>", "wall-clock cap per invocation, minutes", "45")
  .option("--work-root <path>", "directory for workspaces; must be outside the repo (env AFS_WORK_ROOT)")
  .option("--starter-dir <path>", "override the starter app directory (for harness checks with a fixture app)")
  .option("--tests-dir <path>", "directory with task<N>/manifest.json test suites (env AFS_TESTS_DIR)")
  .option("--runs-root <path>", "where attempt logs go (default <root>/runs/v2)")
  .option("--root <path>", "repository root", defaultRoot)
  .option("--agent <kind>", "agent adapter: claude or stub", "claude")
  .option("--isolation <kind>", "container (default for a real agent) or host-test (stub agent only)")
  .option("--preflight-host-db-port <port>", "port probed for the host PostgreSQL by the pre-flight check (default 5432)")
  .option("--stub-script <file>", "JSON script for --agent stub")
  .option("--keep-database", "do not drop the attempt database at the end", false)
  .option("--remove-workspace", "delete the workspace at the end", false)
  .action(async (opts) => {
    const { runAttemptCommand } = await import("./harness/cli.js");
    await runAttemptCommand(opts);
  });

program
  .command("study")
  .description("Work through a study schedule, one attempt at a time")
  .requiredOption("--schedule <file>", "schedule.json of the study")
  .requiredOption("--tests-dir <path>", "directory with task<N>/manifest.json test suites")
  .requiredOption("--work-root <path>", "directory for workspaces; must be outside the repo")
  .option("--runs-root <path>", "where attempt logs go (default <repo>/runs/v2)")
  .option("--max-attempts <n>", "end the session after this many scheduled attempts")
  .option("--max-hours <h>", "end the session after this many hours")
  .option("--dry-run", "print the next attempt and run nothing", false)
  .action(async (opts) => {
    const { runStudyCommand } = await import("./study/cli.js");
    process.exitCode = await runStudyCommand(opts, defaultRoot);
  });

program
  .command("list")
  .description("List available categories and tools")
  .action(() => {
    console.log(chalk.bold("\n  Available benchmarks:\n"));
    for (const name of listCategories()) {
      const cat = getCategory(name)!;
      console.log(chalk.white(`  ${name}`));
      console.log(chalk.dim(`    Tools: ${cat.tools.join(", ")}`));
      console.log(chalk.dim(`    Tasks: ${cat.tasks.length}\n`));
    }
  });

program.parse();
