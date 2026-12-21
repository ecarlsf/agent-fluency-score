/**
 * One study runner per runs folder. The lock holds the runner's pid and, while an attempt runs, the attempt's pid:
 * the attempt has its own process group and can outlive a runner that was killed.
 */
import fs from "node:fs";
import path from "node:path";

export const LOCK_FILE = ".study.lock";

function alive(pid: unknown): boolean {
  if (typeof pid !== "number" || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === "EPERM"; }
}

export interface Lock {
  setChild(pid: number | undefined): void;
  release(): void;
}

export function takeLock(runsRoot: string): Lock {
  fs.mkdirSync(runsRoot, { recursive: true });
  const file = path.join(runsRoot, LOCK_FILE);
  const body = (child?: number) => JSON.stringify({ pid: process.pid, child }) + "\n";
  const create = () => fs.writeFileSync(file, body(), { flag: "wx" });
  try {
    create();
  } catch (e: any) {
    if (e.code !== "EEXIST") throw e;
    let held: { pid?: number; child?: number } = {};
    try { held = JSON.parse(fs.readFileSync(file, "utf-8")); } catch { /* unreadable: stale */ }
    const holder = alive(held.pid) ? `another study runner (pid ${held.pid})`
      : alive(held.child) ? `an attempt left running by a stopped runner (pid ${held.child})`
      : null;
    if (holder) throw new Error(`The lock ${file} is held by ${holder}. Wait for it to end. If that pid is something else, delete the file.`);
    fs.rmSync(file, { force: true });
    create();
  }
  return {
    setChild: (pid) => fs.writeFileSync(file, body(pid)),
    release: () => fs.rmSync(file, { force: true }),
  };
}
