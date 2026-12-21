/**
 * The study runner: asks the session rule for the next attempt, runs it as a child `attempt` command, and repeats.
 * All state comes from the records under the runs folder. The rule is nextAction (analysis/schedule.ts); this file
 * only decides when to ask it to close the session, and when to stop without closing.
 */
import type { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import {
  CATEGORY, MAX_RESPONSES, PINNED_EFFORT, PINNED_MODEL, SESSION_IDLE_MS, UTILIZATION_STOP, WALL_CLOCK_MINUTES,
} from "../analysis/constants.js";
import { readTranscripts, slotKey } from "../analysis/records.js";
import { checkSchedule, nextAction, type NextAction, type Schedule, type SlotState } from "../analysis/schedule.js";
import { judgeRuns, readSchedule, slotStates, type Judged, type JudgedAttempt } from "../analysis/study.js";
import { assertWorkRootOutsideRepo } from "../harness/attempt.js";
import { containerName, CONTAINER_LABEL } from "../isolation/container.js";
import { takeLock, type Lock } from "./lock.js";
import type { AttemptHandle } from "./system.js";

/** The dedicated database server's container. It is expected to run during a session. */
const DB_CONTAINER = "appdb";

export interface StudyOptions {
  schedule: string;
  testsDir: string;
  workRoot: string;
  runsRoot: string;
  repoRoot: string;
  maxAttempts?: number;
  maxHours?: number;
  dryRun?: boolean;
  /** Interrupts closer together than this are one key press: npx and tsx may pass a signal on twice. */
  repeatMs?: number;
}

export interface StudyDeps {
  /** Runs `src/index.ts <args>`. */
  attempt(args: string[]): AttemptHandle;
  docker(args: string[]): string | null;
  gitChanges(repoRoot: string): string | null;
  env: NodeJS.ProcessEnv;
  now(): number;
  log(line: string): void;
  /** Where SIGINT and SIGTERM arrive (the process). */
  signals: EventEmitter;
}

type Run = Exclude<NextAction, { kind: "wait" } | { kind: "done" }>;

export function attemptArgs(o: StudyOptions, tool: string, task: number, rep: number): string[] {
  return [
    "attempt", "-c", CATEGORY, "-t", tool, "--task", String(task), "--rep", String(rep),
    "--model", PINNED_MODEL, "--effort", PINNED_EFFORT,
    "--max-responses", String(MAX_RESPONSES), "--wall-clock-minutes", String(WALL_CLOCK_MINUTES),
    "--agent", "claude", "--isolation", "container",
    "--work-root", path.resolve(o.workRoot), "--tests-dir", path.resolve(o.testsDir), "--runs-root", path.resolve(o.runsRoot),
  ];
}

const target = (a: Run) => ("slot" in a ? a.slot : a);
const label = (a: Run) => ("slot" in a ? `slot ${a.slot.slot}` : `sentinel ${a.sentinel}`);

/**
 * The next action for the records as they are. A record still "running" is treated as void: this runner holds the
 * lock and has no child of its own at this point, so no harness process is running it and it crashed.
 *
 * A session that a stop left open and idle for over an hour is closed first: its sentinels should bracket one stretch
 * of running, not two. Checked every time, so a void sentinel is re-run before the question comes up again.
 */
function decide(schedule: Schedule, runsRoot: string, endSession: boolean, nowMs: number) {
  const judged = judgeRuns(runsRoot);
  const last = Math.max(...judged.all.map(({ attempt: { record: r } }) => Date.parse(r.endedAt ?? r.startedAt)));
  const idle = nowMs - last > SESSION_IDLE_MS;
  const states = slotStates(schedule, judged);
  const crashed = (s: SlotState): SlotState => (s.state === "running" ? { ...s, state: "void" } : s);
  return { judged, idle, action: nextAction(schedule, states.slots.map(crashed), states.sentinels.map(crashed), endSession || idle) };
}

const latestAt = (judged: Judged, tool: string, task: number, rep: number): JudgedAttempt | undefined =>
  judged.all.find((j) => j.attempt.latest && slotKey(j.attempt.tool, j.attempt.task, j.attempt.rep) === slotKey(tool, task, rep));

/** Why the usage limit ends the session, or null. Reads the last rate_limit_event of the most recent attempt. */
export function usageFull(judged: Judged, nowMs: number): string | null {
  const last = [...judged.all].sort((a, b) => b.attempt.record.startedAt.localeCompare(a.attempt.record.startedAt))[0];
  if (!last) return null;
  const transcripts = readTranscripts(last.attempt);
  for (const inv of [...last.attempt.record.invocations].reverse()) {
    for (const line of [...(transcripts.get(inv.transcriptFile) ?? [])].reverse()) {
      const event = line.event as any;
      if (event?.type !== "rate_limit_event") continue;
      for (const [name, w] of Object.entries<any>(event.rate_limit_info?.unifiedWindows ?? {})) {
        // A window that has reset since the event is no longer full.
        if (w.utilization >= UTILIZATION_STOP && !(w.resetsAt * 1000 <= nowMs)) {
          return `the ${name} usage window is at ${w.utilization}` + (w.resetsAt ? ` (resets ${new Date(w.resetsAt * 1000).toISOString()})` : "");
        }
      }
      return null;
    }
  }
  return null;
}

/** Removes the containers of attempts whose record still says "running". Nothing else is touched. */
export function removeInterrupted(runsRoot: string, d: Pick<StudyDeps, "docker" | "log">): void {
  for (const { attempt } of judgeRuns(runsRoot).all) {
    const r = attempt.record as typeof attempt.record & { workspace?: { neutralId?: string } };
    const id = r.workspace?.neutralId;
    if (!attempt.latest || r.status !== "running" || !id || !/^[0-9a-z]{8,}$/.test(id)) continue;
    const listed = d.docker(["ps", "-aq", "--filter", `label=${CONTAINER_LABEL}`]);
    if (listed === null) { d.log(`warning: docker did not answer; containers of ${r.attemptId} may be left running`); continue; }
    for (const c of listed.split("\n").filter(Boolean)) {
      const [name, ...mounts] = (d.docker(["inspect", "--format", "{{.Name}}{{range .Mounts}}\t{{.Source}}{{end}}", c]) ?? "").trim().split("\t");
      const n = name.replace(/^\//, "");
      // Agent and dev-server containers are named from the id; setup and build containers only mount its workspace.
      const ofAttempt = n === containerName(id, "agent") || n === containerName(id, "app") || mounts.some((m) => m.endsWith(`/attempts/${id}/workspace`));
      if (!ofAttempt) continue;
      d.log(d.docker(["rm", "-f", c]) === null ? `warning: could not remove container ${n}` : `removed container ${n} of the interrupted attempt ${r.attemptId}`);
    }
  }
}

/** Everything that must hold before money is spent. */
function problems(o: StudyOptions, d: StudyDeps, schedule: Schedule): string[] {
  const out = checkSchedule(schedule).map((p) => `schedule: ${p}`);
  const changes = d.gitChanges(o.repoRoot);
  if (changes === null) out.push("git status failed");
  else if (changes) out.push(`tracked files have uncommitted changes:\n${changes}`);
  if (!d.env.CLAUDE_CODE_OAUTH_TOKEN) out.push("CLAUDE_CODE_OAUTH_TOKEN is not set");
  try { assertWorkRootOutsideRepo(o.workRoot, o.repoRoot); } catch (e: any) { out.push(e.message); }
  if (!fs.existsSync(o.testsDir)) out.push(`tests folder not found: ${o.testsDir}`);
  return out;
}

/** Runs attempts until the session ends. Returns the exit code: 0 ended cleanly, 1 refused or stopped, 130 killed. */
export async function runStudy(o: StudyOptions, d: StudyDeps): Promise<number> {
  const refuse = (why: string) => { d.log(`Not starting: ${why}`); return 1; };
  let schedule: Schedule;
  try { schedule = readSchedule(o.schedule); } catch (e: any) { return refuse(`cannot read the schedule: ${e.message}`); }
  const found = problems(o, d, schedule);

  if (o.dryRun) {
    for (const p of found) d.log(`A real run would refuse: ${p}`);
    if (checkSchedule(schedule).length) return 1;
    let { judged, action } = decide(schedule, o.runsRoot, false, d.now());
    const full = usageFull(judged, d.now());
    if (full) { d.log(`The session would end: ${full}.`); action = decide(schedule, o.runsRoot, true, d.now()).action; }
    if (action.kind === "done" || action.kind === "wait" || (full && action.kind === "open_session")) {
      d.log("Nothing to run.");
      return 0;
    }
    const t = target(action);
    d.log(`Next: ${action.kind}, ${label(action)}, ${t.tool} task ${t.task} rep ${t.rep}`);
    d.log(`npx tsx src/index.ts ${attemptArgs(o, t.tool, t.task, t.rep).map((a) => (/^[\w./:=-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(" ")}`);
    return 0;
  }

  if (found.length) return refuse(found.join("\n  "));
  let lock: Lock;
  try { lock = takeLock(o.runsRoot); } catch (e: any) { return refuse(e.message); }

  let ending: string | null = null;
  let killed = false;
  let child: AttemptHandle | null = null;
  let pressedAt: number | null = null;
  const interrupt = () => {
    const now = Date.now();
    if (pressedAt === null) {
      pressedAt = now;
      ending ??= "interrupted";
      d.log("\nInterrupted. The running attempt will finish, then the session closes. Press Ctrl-C again to kill it.");
    } else if (!killed && now - pressedAt >= (o.repeatMs ?? 1000)) {
      killed = true;
      d.log("\nSecond interrupt: killing the running attempt.");
      child?.kill();
    }
  };
  d.signals.on("SIGINT", interrupt);
  d.signals.on("SIGTERM", interrupt);

  try {
    removeInterrupted(o.runsRoot, d);
    const others = (d.docker(["ps", "--format", "{{.Names}}"]) ?? "").split("\n").filter((n) => n && n !== DB_CONTAINER);
    if (others.length) d.log(`warning: other containers are running: ${others.join(", ")}`);

    const startedAt = d.now();
    let attempts = 0;
    let voidsInARow = 0;
    const stop = (why: string, todo: string) => {
      d.log(`\nSTOPPED: ${why}\nNo closing sentinel was run. ${todo}`);
      return 1;
    };

    for (;;) {
      if (killed) return 130;
      if (o.maxAttempts !== undefined && attempts >= o.maxAttempts) ending ??= "--max-attempts reached";
      if (o.maxHours !== undefined && d.now() - startedAt >= o.maxHours * 3_600_000) ending ??= "--max-hours reached";
      ending ??= usageFull(judgeRuns(o.runsRoot), d.now());
      const { judged, action, idle } = decide(schedule, o.runsRoot, ending !== null, d.now());
      if (action.kind === "done") { d.log(action.message); return 0; }
      if (action.kind === "wait") return stop(action.message, "Check the records."); // unreachable: none is "running" here
      if (ending !== null && action.kind === "open_session") { d.log(`Session ended: ${ending}. Run the same command again to continue.`); return 0; }

      if (ending === null && idle && action.kind === "close_session") d.log("\nThe last session was left open for over an hour. Closing it before a new one opens.");

      const t = target(action);
      const before = latestAt(judged, t.tool, t.task, t.rep)?.attempt.record.attemptId;
      d.log(`\n=== ${label(action)}: ${t.tool} task ${t.task} rep ${t.rep}`);
      child = d.attempt(attemptArgs(o, t.tool, t.task, t.rep));
      lock.setChild(child.pid);
      const code = await child.done;
      child = null;
      lock.setChild(undefined);
      if (killed) return 130;
      if ("slot" in action) attempts++;

      const after = judgeRuns(o.runsRoot);
      const j = latestAt(after, t.tool, t.task, t.rep);
      if (!j || j.attempt.record.attemptId === before) {
        return stop(`the attempt command wrote no record (exit code ${code}).`, "Fix the error printed above, then run the same command again.");
      }
      const r = j.attempt.record;
      const done = slotStates(schedule, after).slots.filter((s) => s.state === "valid").length;
      d.log([
        label(action), t.tool, `task ${t.task}`,
        `${j.void ? "void" : r.outcome.passed ? "pass" : "fail"} (${r.outcome.endReason})`,
        r.outcome.costUsd === null ? "cost unknown" : `$${r.outcome.costUsd.toFixed(2)}`,
        `${(r.totals.attemptWallMs / 60_000).toFixed(1)} min`,
        `void reasons: ${j.reasons.map((x) => `${x.rule} (${x.detail})`).join("; ") || "none"}`,
        `${done}/${schedule.slots.length} slots done`,
      ].join(" | "));

      const record = path.join(j.attempt.dir, "attempt.json");
      if (j.reasons.some((x) => x.rule === "service_error")) {
        return stop("a rate-limit or service error.", "Wait until the limit resets or the service recovers, then run the same command again.");
      }
      if (code !== 0 || r.outcome.harnessError || r.harnessError || j.reasons.some((x) => x.rule === "harness_failure")) {
        return stop(`a harness error: ${r.harnessError?.split("\n").slice(0, 6).join("\n") ?? `exit code ${code}`}`,
          `Read ${record}, fix the cause, commit, then run the same command again.`);
      }
      voidsInARow = j.void ? voidsInARow + 1 : 0;
      if (voidsInARow >= 2) return stop("two attempts in a row were void.", `Read ${record} and the one before it, fix the cause, then run the same command again.`);
    }
  } finally {
    d.signals.off("SIGINT", interrupt);
    d.signals.off("SIGTERM", interrupt);
    // A killed or crashed attempt leaves its containers, and the agent in them, running.
    try { removeInterrupted(o.runsRoot, d); } finally { lock.release(); }
  }
}
