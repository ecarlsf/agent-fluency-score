/** What the study runner asks of the machine: child processes, Docker and git. Tests replace these. */
import { spawn, spawnSync } from "node:child_process";

export interface AttemptHandle {
  pid?: number;
  /** Exit code; null if the process was killed or never started. */
  done: Promise<number | null>;
  /** Kills the process and everything in its process group. */
  kill(): void;
}

/**
 * Starts a child in its own process group, so that Ctrl-C in the terminal reaches the runner and not the child.
 * Output goes straight through; stdin is closed, since a background group may not read the terminal.
 */
export function spawnAttempt(command: string, args: string[], cwd?: string): AttemptHandle {
  const child = spawn(command, args, { cwd, detached: true, stdio: ["ignore", "inherit", "inherit"] });
  const done = new Promise<number | null>((resolve) => {
    child.on("error", (e) => { console.error(`could not start the attempt: ${e.message}`); resolve(null); });
    child.on("exit", (code) => resolve(code));
  });
  const kill = () => {
    if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } }
  };
  return { pid: child.pid, done, kill };
}

/** Output of a docker command, or null if it failed. */
export function docker(args: string[]): string | null {
  const r = spawnSync("docker", args, { encoding: "utf-8", timeout: 60_000 });
  return r.status === 0 ? r.stdout : null;
}

/** Uncommitted changes to tracked files, one per line; null if git failed. */
export function gitChanges(repoRoot: string): string | null {
  const r = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: repoRoot, encoding: "utf-8" });
  return r.status === 0 ? r.stdout.trim() : null;
}
