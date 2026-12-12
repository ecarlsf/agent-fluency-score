/**
 * Verification procedure, identical for every tool:
 *  1. stop leftover processes started in the workspace
 *  2. drop and recreate the attempt database
 *  3. npm run db:setup (no TTY)
 *  4. npm run build
 *  5. start the app in development mode; run the task's tests in ordered phases,
 *     restarting the app before any phase that asks for it
 *
 * Tests live in a directory passed in by the caller. Layout:
 *   <testsDir>/task<N>/manifest.json
 *   { "phases": [ { "name": "seed-checks", "command": ["npx","playwright","test","a.spec.ts"],
 *                   "restartBefore": false, "timeoutMs": 600000 }, ... ] }
 * Each phase command runs with cwd = <testsDir>/task<N>/ and these env vars:
 *   BASE_URL, APP_DIR, DATABASE_URL, TASK, PHASE.
 * A phase passes when its command exits 0. Phases run in order and the run stops
 * at the first failing phase. "restartBefore": true makes the harness stop the
 * app and start it again (same database) before that phase, so a test can write
 * in one phase and read back after a restart in the next.
 */
import { ChildProcess, spawn } from "child_process";
import fs from "fs";
import net from "net";
import path from "path";
import { runCmd } from "./shell.js";
import type { Isolation } from "./isolation.js";
import { stopProcessesInside } from "./shell.js";
import type { Verification, VerifyStep, Warmup } from "./record.js";

export interface Phase {
  name: string;
  command: string[];
  restartBefore?: boolean;
  timeoutMs?: number;
}
export interface Manifest {
  /** Paths (e.g. "/api/projects") requested once, after each app start, before any phase runs. */
  warmup?: string[];
  phases: Phase[];
}

/** Fixed limit for each warm-up request. Warm-up is outside every test timeout. */
export const WARMUP_TIMEOUT_MS = 120_000;
/** Last part of the app's server log kept for the recovery message. */
export const SERVER_LOG_TAIL_CHARS = 3000;

export interface VerifyOptions {
  workspace: string;
  neutralId: string;
  isolation: Isolation;
  databaseUrl: string;
  testsDir: string;
  taskId: number;
  logFile: string; // absolute path; full step output appended here
  afterInvocation: number;
  timeouts?: { dbSetupMs?: number; buildMs?: number; appStartMs?: number; defaultPhaseMs?: number };
}

export interface VerifyOutcome {
  verification: Verification;
  /** Raw output of the failing step, for the cleaning function. Empty when passed. */
  failureOutput: string;
  /** End of the app's server log, raw. Set when the tests step failed. */
  serverLogTail: string;
}

export function loadManifest(testsDir: string, taskId: number): Manifest {
  const p = path.join(testsDir, `task${taskId}`, "manifest.json");
  if (!fs.existsSync(p)) throw new Error(`No test manifest for task ${taskId}: ${p}`);
  const m = JSON.parse(fs.readFileSync(p, "utf-8")) as Manifest;
  if (!Array.isArray(m.phases) || m.phases.length === 0) throw new Error(`Manifest has no phases: ${p}`);
  if (m.warmup !== undefined && (!Array.isArray(m.warmup) || m.warmup.some((w) => typeof w !== "string" || !w.startsWith("/")))) {
    throw new Error(`"warmup" in ${p} must be an array of paths starting with /`);
  }
  for (const ph of m.phases) {
    if (!ph.name || !Array.isArray(ph.command) || ph.command.length === 0) {
      throw new Error(`Bad phase in ${p}: each phase needs "name" and a non-empty "command" array`);
    }
  }
  return m;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHttp(url: string, timeoutMs: number, alive: () => boolean): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && alive()) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      return true; // any HTTP response means the server is up
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

class AppProcess {
  child: ChildProcess | null = null;
  output = "";
  exited = false;
  constructor(private o: VerifyOptions, private port: number, private env: NodeJS.ProcessEnv) {}

  async start(timeoutMs: number): Promise<boolean> {
    this.exited = false;
    const w = this.o.isolation.wrapVerifyCommand?.("dev", "npm", ["run", "dev"], {
      workspace: this.o.workspace, neutralId: this.o.neutralId, databaseUrl: this.o.databaseUrl, port: this.port,
    }) ?? { command: "npm", args: ["run", "dev"] };
    this.child = spawn(w.command, w.args, {
      cwd: this.o.workspace,
      env: { ...process.env, ...this.env, ...(w as any).env, PORT: String(this.port) },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const add = (c: Buffer) => { if (this.output.length < 2_000_000) this.output += c.toString(); };
    this.child.stdout!.on("data", add);
    this.child.stderr!.on("data", add);
    this.child.on("close", () => { this.exited = true; });
    return waitForHttp(`${this.base()}/`, timeoutMs, () => !this.exited);
  }

  base(): string { return this.o.isolation.appBaseUrl?.(this.port) ?? `http://127.0.0.1:${this.port}`; }

  async stop(): Promise<void> {
    const pid = this.child?.pid;
    if (pid) {
      try { process.kill(-pid, "SIGTERM"); } catch { /* gone */ }
      await new Promise((r) => setTimeout(r, 800));
      try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
    }
    this.child = null;
    if (this.o.isolation.stopApp) await this.o.isolation.stopApp({ workspace: this.o.workspace, neutralId: this.o.neutralId });
    else await stopProcessesInside(this.o.workspace);
  }
}

export async function verify(o: VerifyOptions): Promise<VerifyOutcome> {
  const startedAt = new Date().toISOString();
  const steps: VerifyStep[] = [];
  const t = { dbSetupMs: 300_000, buildMs: 600_000, appStartMs: 120_000, defaultPhaseMs: 600_000, ...o.timeouts };
  const log = (title: string, body: string) =>
    fs.appendFileSync(o.logFile, `\n===== ${title} =====\n${body}\n`);
  const baseEnv: NodeJS.ProcessEnv = {
    DATABASE_URL: o.databaseUrl, TZ: "UTC", CI: "1", NEXT_TELEMETRY_DISABLED: "1", FORCE_COLOR: "0",
  };

  let failedStep: string | null = null;
  let failedPhase: string | null = null;
  let failureOutput = "";
  let serverLogTail = "";
  let harnessFault = false;
  const warmups: Warmup[] = [];
  let app: AppProcess | null = null;

  const fail = (step: string, output: string, phase?: string) => {
    failedStep = step; failedPhase = phase ?? null; failureOutput = output;
  };
  const record = (s: VerifyStep) => steps.push(s);

  try {
    // 1. stop leftover processes
    const t1 = Date.now();
    const killed = o.isolation.stopAgentProcesses
      ? (await o.isolation.stopAgentProcesses({ workspace: o.workspace, neutralId: o.neutralId }), [])
      : await stopProcessesInside(o.workspace);
    log("stop_processes", `stopped pids: ${killed.join(", ") || "(none)"}`);
    record({ name: "stop_processes", ok: true, exitCode: 0, timedOut: false, durationMs: Date.now() - t1 });

    // 2. fresh database
    const t2 = Date.now();
    try {
      await o.isolation.resetDatabase({ neutralId: o.neutralId });
      record({ name: "db_reset", ok: true, exitCode: 0, timedOut: false, durationMs: Date.now() - t2 });
    } catch (e: any) {
      record({ name: "db_reset", ok: false, exitCode: null, timedOut: false, durationMs: Date.now() - t2 });
      log("db_reset", String(e.stderr ?? e.message));
      harnessFault = true;
      fail("db_reset", String(e.stderr ?? e.message));
      return finish();
    }

    // 3. db:setup  4. build
    for (const [name, script, timeoutMs] of [
      ["db_setup", "db:setup", t.dbSetupMs],
      ["build", "build", t.buildMs],
    ] as const) {
      const w = o.isolation.wrapVerifyCommand?.(name, "npm", ["run", script], {
        workspace: o.workspace, neutralId: o.neutralId, databaseUrl: o.databaseUrl,
      }) ?? { command: "npm", args: ["run", script] };
      const r = await runCmd(w.command, w.args, { cwd: o.workspace, env: { ...baseEnv, ...(w as any).env }, timeoutMs });
      log(`${name} (npm run ${script}) exit=${r.exitCode} timedOut=${r.timedOut}`, r.output);
      const ok = r.exitCode === 0 && !r.timedOut;
      record({ name, ok, exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs });
      if (!ok) {
        fail(name, r.timedOut ? `${r.output}\n[timed out after ${timeoutMs} ms]` : r.output);
        return finish();
      }
    }

    // 5. start app, run phases
    const manifest = loadManifest(o.testsDir, o.taskId);
    const port = await freePort();
    app = new AppProcess(o, port, baseEnv);
    const t5 = Date.now();
    const up = await app.start(t.appStartMs);
    log("start_app", app.output);
    record({ name: "start_app", ok: up, exitCode: null, timedOut: false, durationMs: Date.now() - t5 });
    if (!up) { fail("start_app", app.output || "The app did not respond on its port."); return finish(); }

    await warm(manifest, undefined);

    for (const phase of manifest.phases) {
      if (phase.restartBefore) {
        const tr = Date.now();
        await app.stop();
        app.output = "";
        const ok = await app.start(t.appStartMs);
        log(`restart before phase ${phase.name}`, app.output);
        record({ name: "restart_app", ok, exitCode: null, timedOut: false, durationMs: Date.now() - tr, phase: phase.name });
        if (!ok) { fail("start_app", app.output || "The app did not respond after restart.", phase.name); return finish(); }
        await warm(manifest, phase.name);
      }
      const [cmd, ...args] = phase.command;
      const r = await runCmd(cmd, args, {
        cwd: path.join(o.testsDir, `task${o.taskId}`),
        env: {
          ...baseEnv, BASE_URL: app.base(), APP_DIR: o.workspace,
          TASK: String(o.taskId), PHASE: phase.name,
        },
        timeoutMs: phase.timeoutMs ?? t.defaultPhaseMs,
      });
      log(`tests phase ${phase.name} exit=${r.exitCode} timedOut=${r.timedOut}`, r.output);
      const ok = r.exitCode === 0 && !r.timedOut;
      record({ name: "tests", ok, exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs, phase: phase.name });
      if (!ok) {
        fail("tests", r.output, phase.name);
        serverLogTail = app.output.slice(-SERVER_LOG_TAIL_CHARS);
        log("app server log at failure", app.output);
        return finish();
      }
    }
    return finish();
  } catch (e: any) {
    log("verify_error", String(e?.stack ?? e));
    harnessFault = true;
    fail("verify_error", String(e?.message ?? e));
    return finish();
  } finally {
    if (app) await app.stop();
    if (!o.isolation.stopApp) await stopProcessesInside(o.workspace);
  }

  async function warm(manifest: Manifest, phase: string | undefined): Promise<void> {
    for (const p of manifest.warmup ?? []) {
      const t0 = Date.now();
      let status: number | null = null;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), WARMUP_TIMEOUT_MS);
        const res = await fetch(`${app!.base()}${p}`, { signal: ctrl.signal });
        status = res.status;
        await res.arrayBuffer();
        clearTimeout(timer);
      } catch { /* recorded as status null */ }
      warmups.push({ path: p, status, durationMs: Date.now() - t0, afterRestartBefore: phase ?? null });
    }
  }

  function finish(): VerifyOutcome {
    return {
      verification: {
        afterInvocation: o.afterInvocation,
        startedAt,
        endedAt: new Date().toISOString(),
        passed: failedStep === null,
        failedStep,
        failedPhase,
        steps,
        logFile: path.basename(o.logFile),
        harnessFault,
        warmups,
      },
      failureOutput,
      serverLogTail,
    };
  }
}
