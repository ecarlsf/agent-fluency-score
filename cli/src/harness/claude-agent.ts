/**
 * The real adapter: spawns the `claude` CLI asynchronously and streams its
 * stream-json output into the transcript as it arrives.
 *
 * NOT executed by the unit tests. Flags used (checked against `claude --help`
 * for 2.1.323): -p, --output-format stream-json, --verbose, --model, --effort,
 * --resume, --dangerously-skip-permissions.
 * The CLI has no flag for a cap on model responses, so the cap is enforced here:
 * the process is killed when the count of distinct assistant messages exceeds it.
 */
import { spawn, execFileSync } from "child_process";
import fs from "fs";
import { AgentAdapter, InvocationRequest, InvocationResult, StreamSession } from "./agent.js";
import type { Isolation } from "./isolation.js";
import { hostTestIsolation } from "./isolation.js";

export interface ClaudeAdapterOptions {
  isolation?: Isolation;
  /** Extra CLI args appended to every invocation. */
  extraArgs?: string[];
  /** Pass --dangerously-skip-permissions (the agent runs unattended). Default true. */
  skipPermissions?: boolean;
  command?: string;
  /** After a result event, wait this long for the process to exit before stopping it. Default 15000. */
  afterResultGraceMs?: number;
}

/**
 * The prompt is NOT in the arguments: it goes in on stdin. The prompts name
 * commands such as `npm run dev`, so with the prompt on the command line an
 * agent that runs `pkill -f "npm run dev"` to stop its own dev server also
 * matches, and kills, its own CLI process. That ended a shakedown attempt.
 */
export function buildClaudeArgs(req: InvocationRequest, opts: ClaudeAdapterOptions = {}): string[] {
  const args: string[] = [];
  if (req.sessionId) args.push("--resume", req.sessionId);
  args.push("-p", "--output-format", "stream-json", "--verbose", "--model", req.model);
  if (req.effort) args.push("--effort", req.effort);
  if (opts.skipPermissions !== false) args.push("--dangerously-skip-permissions");
  args.push(...(opts.extraArgs ?? []));
  return args;
}

export class ClaudeAgent implements AgentAdapter {
  readonly name = "claude";
  private isolation: Isolation;
  private command: string;

  constructor(private opts: ClaudeAdapterOptions = {}) {
    this.isolation = opts.isolation ?? hostTestIsolation;
    this.command = opts.command ?? "claude";
  }

  async version(): Promise<string> {
    const env = { ...process.env };
    delete env.CLAUDECODE;
    return execFileSync(this.command, ["--version"], { encoding: "utf-8", env, timeout: 15000 }).trim();
  }

  invoke(req: InvocationRequest): Promise<InvocationResult> {
    const session = new StreamSession(req);
    const args = buildClaudeArgs(req, this.opts);
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.isolation.agentEnv?.(), TZ: "UTC" };
    delete env.CLAUDECODE; // allow spawning from inside another agent session
    const neutralId = req.neutralId;
    const spawnSpec = this.isolation.wrapAgentSpawn
      ? this.isolation.wrapAgentSpawn(this.command, args, { workspace: req.cwd, neutralId })
      : { command: this.command, args };
    fs.writeFileSync(req.stderrPath, "");

    return new Promise((resolve) => {
      const child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd: req.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true, // own process group, so the whole tree can be killed
      });
      const pid = child.pid;
      child.stdin.on("error", () => { /* the process ended before reading it; the exit is handled below */ });
      child.stdin.end(req.prompt);
      let buf = "";
      let done = false;
      let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
      let drainTimer: NodeJS.Timeout | null = null;
      let afterResultTimer: NodeJS.Timeout | null = null;

      const killGroup = (sig: NodeJS.Signals) => {
        if (pid) { try { process.kill(-pid, sig); } catch { /* group already gone */ } }
      };
      const hardKill = () => {
        // The agent may run inside a container: stop what is left in there too.
        Promise.resolve(this.isolation.stopAgentProcesses?.({ workspace: req.cwd, neutralId })).catch(() => {});
        killGroup("SIGTERM");
        setTimeout(() => killGroup("SIGKILL"), 3000).unref();
      };
      const cap = (kind: "responses" | "wallclock") => {
        if (session.requestCap(kind)) hardKill();
      };
      const wallTimer = setTimeout(() => cap("wallclock"), req.wallClockMs);

      const handle = (line: string) => {
        if (session.onLine(line)) cap("responses");
        if (session.resultSeen && !afterResultTimer) {
          // The result is in. A well-behaved CLI exits now; if it does not, stop it.
          afterResultTimer = setTimeout(hardKill, this.opts.afterResultGraceMs ?? AFTER_RESULT_GRACE_MS);
        }
      };
      child.stdout.setEncoding("utf-8");
      child.stdout.on("data", (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          handle(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      child.stderr.setEncoding("utf-8");
      child.stderr.on("data", (c: string) => session.stderr(c));

      // Settle on process exit plus a short drain. Do NOT wait for the streams to
      // close: a background child that inherited stdout would hold them open.
      const settle = () => {
        if (done || !exited) return;
        done = true;
        clearTimeout(wallTimer);
        if (drainTimer) clearTimeout(drainTimer);
        if (afterResultTimer) clearTimeout(afterResultTimer);
        if (buf.trim()) handle(buf);
        buf = "";
        killGroup("SIGKILL"); // leftovers from the agent's process group
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(session.finish(exited));
      };
      child.on("error", (err) => {
        session.stderr(`spawn error: ${err.message}\n`);
        exited = { code: null, signal: null };
        settle();
      });
      child.on("exit", (code, signal) => {
        exited = { code, signal };
        let open = 2;
        const one = () => { if (--open === 0) settle(); };
        child.stdout.once("close", one);
        child.stderr.once("close", one);
        drainTimer = setTimeout(settle, DRAIN_MS);
      });
    });
  }
}

/** After the process exits, wait this long for buffered output before giving up on open streams. */
export const DRAIN_MS = 1500;
/** After a result event, wait this long for the process to exit on its own. */
export const AFTER_RESULT_GRACE_MS = 15000;
