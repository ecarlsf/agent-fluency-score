import { spawn, execFileSync } from "child_process";
import fs from "fs";
import os from "os";

export interface CmdResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  output: string; // stdout + stderr interleaved as received
  durationMs: number;
}

/** Run a command with no stdin (so no TTY), in its own process group, with a timeout. */
export function runCmd(
  command: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<CmdResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    let timedOut = false;
    const add = (c: Buffer) => { if (output.length < 5_000_000) output += c.toString(); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }
    }, opts.timeoutMs);
    child.on("error", (e) => { output += `spawn error: ${e.message}\n`; });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // Kill any stragglers left in the group.
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* none */ } }
      resolve({ exitCode: code, signal, timedOut, output, durationMs: Date.now() - start });
    });
  });
}

export function tryExec(command: string, args: string[], cwd?: string): string | null {
  try {
    return execFileSync(command, args, { cwd, encoding: "utf-8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function currentOsUser(): string {
  return os.userInfo().username;
}

export function pgUser(): string {
  return process.env.PGUSER || currentOsUser();
}

/** PIDs whose current directory is inside `dir`, excluding this process. */
export function pidsWithCwdInside(dir: string): number[] {
  const real = fs.realpathSync(dir);
  const out = tryExec("lsof", ["-d", "cwd", "-F", "pn"]);
  if (!out) return [];
  const pids: number[] = [];
  let cur = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) cur = parseInt(line.slice(1), 10);
    else if (line.startsWith("n")) {
      const p = line.slice(1);
      if ((p === real || p.startsWith(real + "/")) && cur !== process.pid) pids.push(cur);
    }
  }
  return [...new Set(pids)];
}

export async function stopProcessesInside(dir: string): Promise<number[]> {
  const pids = pidsWithCwdInside(dir);
  for (const pid of pids) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
  if (pids.length) {
    for (let i = 0; i < 15 && pidsWithCwdInside(dir).length > 0; i++) await new Promise((r) => setTimeout(r, 100));
    for (const pid of pidsWithCwdInside(dir)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  }
  return pids;
}
