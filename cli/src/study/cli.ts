/** The `study` command: the runner with the real child process, Docker, git and signals. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runStudy } from "./runner.js";
import { docker, gitChanges, spawnAttempt } from "./system.js";

export async function runStudyCommand(opts: any, repoRoot: string): Promise<number> {
  const maxAttempts = opts.maxAttempts === undefined ? undefined : Number(opts.maxAttempts);
  const maxHours = opts.maxHours === undefined ? undefined : Number(opts.maxHours);
  if ((maxAttempts !== undefined && !(Number.isInteger(maxAttempts) && maxAttempts > 0)) || (maxHours !== undefined && !(maxHours > 0))) {
    console.log("Not starting: --max-attempts must be a positive integer and --max-hours a positive number.");
    return 1;
  }
  const self = fileURLToPath(import.meta.url);
  const index = path.join(path.dirname(self), "..", "index" + path.extname(self));
  const loader = path.extname(self) === ".ts" ? ["--import", "tsx"] : [];
  const cliDir = path.join(path.dirname(self), "../..");

  return runStudy(
    {
      schedule: path.resolve(opts.schedule),
      testsDir: path.resolve(opts.testsDir),
      workRoot: path.resolve(opts.workRoot),
      runsRoot: path.resolve(opts.runsRoot ?? path.join(repoRoot, "runs", "v2")),
      repoRoot,
      maxAttempts,
      maxHours,
      dryRun: opts.dryRun,
    },
    {
      // cliDir so that "--import tsx" resolves; every path passed to the attempt is absolute.
      attempt: (args) => spawnAttempt(process.execPath, [...loader, index, ...args], cliDir),
      docker,
      gitChanges,
      env: process.env,
      now: Date.now,
      log: (line) => console.log(line),
      signals: process,
    },
  );
}
