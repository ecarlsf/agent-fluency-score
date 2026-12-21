/**
 * Stub agent for tests and for dry runs of the harness. It replays a canned
 * transcript, writes canned files into the workspace, and goes through the same
 * StreamSession accounting and the same caps as the real adapter.
 */
import fs from "fs";
import path from "path";
import { AgentAdapter, InvocationRequest, InvocationResult, StreamSession } from "./agent.js";

export interface StubInvocation {
  /** Stream events to replay, in order. */
  events: object[];
  /** Files written into the workspace before the events replay (path relative to cwd). */
  files?: Record<string, string>;
  /** Delay between events, ms. Default 0. */
  eventDelayMs?: number;
  /** After the events, never finish (simulates a hung agent, ended only by a cap). */
  hang?: boolean;
}

export interface StubScript {
  version?: string;
  /** One entry per invocation; the last entry repeats if more invocations occur. */
  invocations: StubInvocation[];
}

export class StubAgent implements AgentAdapter {
  readonly name = "stub";
  private calls = 0;
  /** Running totals of the session, so that resumed invocations report totals as the real CLI does. */
  private totals: { cost: number; usage: Record<string, Record<string, number>> } = { cost: 0, usage: {} };
  readonly prompts: string[] = [];
  constructor(private script: StubScript) {}

  async version(): Promise<string> {
    return this.script.version ?? "stub-1.0.0";
  }

  async invoke(req: InvocationRequest): Promise<InvocationResult> {
    if (!req.sessionId) this.totals = { cost: 0, usage: {} };
    const inv = this.script.invocations[Math.min(this.calls, this.script.invocations.length - 1)];
    this.calls++;
    this.prompts.push(req.prompt);
    fs.writeFileSync(req.stderrPath, "");
    const session = new StreamSession(req);

    for (const [rel, content] of Object.entries(inv.files ?? {})) {
      const dest = path.join(req.cwd, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
    }

    return new Promise((resolve) => {
      let finished = false;
      const end = (signal: string | null, code: number | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(wall);
        resolve(session.finish({ code, signal }));
      };
      const cap = (kind: "responses" | "wallclock") => {
        if (!session.requestCap(kind)) return;
        end("SIGTERM", null);
      };
      const wall = setTimeout(() => cap("wallclock"), req.wallClockMs);

      let i = 0;
      const step = () => {
        if (finished) return;
        if (i >= inv.events.length) {
          if (!inv.hang) end(null, 0);
          return;
        }
        const over = session.onLine(JSON.stringify(this.withRunningTotals(inv.events[i++])));
        if (over) return cap("responses");
        setTimeout(step, inv.eventDelayMs ?? 0);
      };
      step();
    });
  }

  /** A script gives each invocation's own cost and usage; the result event sent on carries the session's totals. */
  private withRunningTotals(ev: any): object {
    if (ev?.type !== "result") return ev;
    const out = { ...ev };
    if (typeof ev.total_cost_usd === "number") out.total_cost_usd = this.totals.cost += ev.total_cost_usd;
    if (ev.modelUsage) {
      for (const [m, u] of Object.entries(ev.modelUsage as Record<string, Record<string, unknown>>)) {
        const t = (this.totals.usage[m] ??= {});
        for (const [k, v] of Object.entries(u)) if (typeof v === "number") t[k] = (t[k] ?? 0) + v;
      }
      out.modelUsage = structuredClone(this.totals.usage);
    }
    return out;
  }
}

// ---- helpers to build canned events ----------------------------------------

export function assistantEvent(opts: {
  id: string;
  model?: string;
  sessionId?: string;
  tools?: { name: string; input?: object }[];
  text?: string;
}): object {
  const content: object[] = [];
  if (opts.text) content.push({ type: "text", text: opts.text });
  for (const t of opts.tools ?? []) content.push({ type: "tool_use", id: `tu_${opts.id}_${t.name}`, name: t.name, input: t.input ?? {} });
  return {
    type: "assistant",
    session_id: opts.sessionId ?? "stub-session",
    message: { id: opts.id, role: "assistant", model: opts.model ?? "stub-model", content },
  };
}

export function resultEvent(opts: {
  costUsd: number;
  model?: string;
  sessionId?: string;
  isError?: boolean;
  text?: string;
  modelUsage?: Record<string, object>;
}): object {
  const model = opts.model ?? "stub-model";
  return {
    type: "result",
    subtype: opts.isError ? "error_during_execution" : "success",
    is_error: opts.isError ?? false,
    duration_ms: 1000,
    duration_api_ms: 900,
    num_turns: 3,
    result: opts.text ?? "done",
    session_id: opts.sessionId ?? "stub-session",
    total_cost_usd: opts.costUsd,
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: opts.modelUsage ?? {
      [model]: {
        inputTokens: 100, outputTokens: 200, cacheReadInputTokens: 300, cacheCreationInputTokens: 400,
        webSearchRequests: 0, costUSD: opts.costUsd,
      },
    },
  };
}
