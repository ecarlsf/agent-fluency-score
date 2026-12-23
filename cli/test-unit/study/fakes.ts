/** A fake attempt command and a scratch study, for the study runner's tests. No agent, no Docker. */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeAttempt, writeAttempt, type FakeSpec } from "../../src/analysis/fake-record.js";
import { makeSchedule } from "../../src/analysis/schedule.js";
import type { Tool } from "../../src/analysis/constants.js";
import type { StudyDeps, StudyOptions } from "../../src/study/runner.js";

export const BASE_MS = Date.UTC(2026, 11, 1);

export function scratch(extra: Partial<StudyOptions> = {}): StudyOptions {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "afs-study-"));
  const o = {
    schedule: path.join(root, "schedule.json"),
    testsDir: path.join(root, "tests"),
    workRoot: path.join(root, "work"),
    runsRoot: path.join(root, "runs"),
    repoRoot: path.join(root, "repo"),
    ...extra,
  };
  fs.mkdirSync(o.testsDir);
  fs.mkdirSync(o.repoRoot);
  fs.writeFileSync(o.schedule, JSON.stringify(makeSchedule(1)));
  return o;
}

export const argValue = (args: string[], name: string) => args[args.indexOf(name) + 1];

let serial = 0;
/** Writes the record the attempt command would have written. `spec` changes the default passing attempt. */
export function fakeRecord(args: string[], spec: Partial<FakeSpec> = {}, edit?: (record: Record<string, any>) => void): void {
  const a = makeAttempt({
    tool: argValue(args, "-t") as Tool, task: Number(argValue(args, "--task")), rep: Number(argValue(args, "--rep")),
    startMs: BASE_MS + ++serial * 3_600_000, costs: [1], passAt: 1, ...spec,
  });
  edit?.(a.record);
  writeAttempt(argValue(args, "--runs-root"), a);
}

export interface Fake {
  deps: StudyDeps;
  /** "tool/taskN/repR" of every attempt started. */
  ran: string[];
  lines: string[];
  dockerCalls: string[][];
}

export interface FakeOptions {
  /** Called for attempt number n (from 1). Default: a passing record, exit code 0. */
  attempt?: (args: string[], n: number) => number | null | void;
  docker?: (args: string[]) => string | null;
  env?: NodeJS.ProcessEnv;
  gitChanges?: string | null;
  now?: () => number;
}

export function fake(f: FakeOptions = {}): Fake {
  const ran: string[] = [];
  const lines: string[] = [];
  const dockerCalls: string[][] = [];
  const deps: StudyDeps = {
    attempt: (args) => {
      ran.push(`${argValue(args, "-t")}/task${argValue(args, "--task")}/rep${argValue(args, "--rep")}`);
      const code = f.attempt ? f.attempt(args, ran.length) : void fakeRecord(args);
      return { done: Promise.resolve(code === undefined ? 0 : code), kill: () => {} };
    },
    docker: (args) => { dockerCalls.push(args); return f.docker ? f.docker(args) : ""; },
    gitChanges: () => (f.gitChanges === undefined ? "" : f.gitChanges),
    env: f.env ?? { CLAUDE_CODE_OAUTH_TOKEN: "test-value-not-a-token" },
    now: f.now ?? (() => BASE_MS),
    log: (l) => lines.push(l),
    signals: new EventEmitter(),
  };
  return { deps, ran, lines, dockerCalls };
}
