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
import { defaultIsolation } from "./isolation.js";

export interface ClaudeAdapterOptions {
  isolation?: Isolation;
  /** Extra CLI args appended to every invocation. */
  extraArgs?: string[];
  /** Pass --dangerously-skip-permissions (the agent runs unattended). Default true. */
  skipPermissions?: boolean;
  command?: string;
}

export function buildClaudeArgs(req: InvocationRequest, opts: ClaudeAdapterOptions = {}): string[] {
  const args: string[] = [];
  if (req.sessionId) args.push("--resume", req.sessionId);
  args.push("-p", req.prompt, "--output-format", "stream-json", "--verbose", "--model", req.model);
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
    this.isolation = opts.isolation ?? defaultIsolation;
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.isolation.agentEnv?.() };
    delete env.CLAUDECODE; // allow spawning from inside another agent session
    const spawnSpec = this.isolation.wrapAgentSpawn
      ? this.isolation.wrapAgentSpawn(this.command, args)
      : { command: this.command, args };
    fs.writeFileSync(req.stderrPath, "");

    return new Promise((resolve) => {
      const child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd: req.cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // own process group, so the whole tree can be killed
      });
      let buf = "";
      let done = false;

      const killTree = (kind: "responses" | "wallclock") => {
        if (session.capKind) return;
        session.capKind = kind;
        session.note("cap_reached", { kind });
        const pid = child.pid;
        if (pid) {
          try { process.kill(-pid, "SIGTERM"); } catch { /* already gone */ }
          setTimeout(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }, 5000).unref();
        }
      };
      const timer = setTimeout(() => killTree("wallclock"), req.wallClockMs);

      const handle = (line: string) => {
        if (session.onLine(line)) killTree("responses");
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

      const finish = (code: number | null, signal: string | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (buf.trim()) handle(buf);
        resolve(session.finish({ code, signal }));
      };
      child.on("error", (err) => {
        session.stderr(`spawn error: ${err.message}\n`);
        finish(null, null);
      });
      child.on("close", (code, signal) => finish(code, signal));
    });
  }
}
