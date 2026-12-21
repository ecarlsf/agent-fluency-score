/**
 * Agent adapter interface and the shared stream accounting used by every adapter.
 *
 * An adapter runs ONE invocation of an agent (one prompt, new or resumed session)
 * and returns a measured result. Every stream event is appended to a transcript
 * file as it arrives, so a killed invocation still leaves a transcript.
 */
import fs from "fs";

export type ExitReason = "completed" | "cap_reached" | "killed" | "error";
export type CapKind = "responses" | "wallclock";

export interface InvocationRequest {
  prompt: string;
  /** Workspace directory the agent works in. */
  cwd: string;
  /** Random id with no tool, task or repetition in it; names the workspace folder. */
  neutralId: string;
  /** Session to resume, or null for a fresh session. */
  sessionId: string | null;
  model: string;
  /** Reasoning effort passed to the agent; null = agent default. */
  effort: string | null;
  /** Cap on model responses; null = no cap. */
  maxResponses: number | null;
  wallClockMs: number;
  transcriptPath: string;
  stderrPath: string;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  webSearchRequests: number;
  costUSD: number | null;
}

export interface InvocationResult {
  sessionId: string | null;
  exitReason: ExitReason;
  capKind: CapKind | null;
  exitCode: number | null;
  signal: string | null;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  /** Cost of this invocation alone; null when no result event arrived or it cannot be worked out (toOwnUsage). */
  costUsd: number | null;
  /** total_cost_usd exactly as the result event gave it. On a resumed session this is the session's running total. */
  reportedCostUsd: number | null;
  /** Per-model usage of this invocation alone; null when absent. */
  modelUsage: Record<string, ModelUsage> | null;
  /** Model with the highest reported cost (or most responses if no usage). */
  mainModel: string | null;
  /** Every model seen in modelUsage or in assistant events. */
  modelsObserved: string[];
  /** Models seen in this invocation's own assistant events. */
  responseModels: string[];
  modelResponses: number;
  toolCalls: Record<string, number>;
  webSearches: number;
  webFetches: number;
  fetchedUrls: string[];
  resultSubtype: string | null;
  isError: boolean | null;
  resultText: string | null;
  apiDurationMs: number | null;
  numTurns: number | null;
  transcriptFile: string;
  /** CLI version the agent itself reported in its init event; null if it reported none. */
  cliVersionObserved: string | null;
}

export interface AgentAdapter {
  readonly name: string;
  version(): Promise<string>;
  invoke(req: InvocationRequest): Promise<InvocationResult>;
}

export function parseModelUsage(raw: unknown): Record<string, ModelUsage> | null {
  if (!raw || typeof raw !== "object") return null;
  const out: Record<string, ModelUsage> = {};
  for (const [model, v] of Object.entries(raw as Record<string, any>)) {
    if (!v || typeof v !== "object") continue;
    out[model] = {
      inputTokens: Number(v.inputTokens ?? 0),
      outputTokens: Number(v.outputTokens ?? 0),
      cacheReadInputTokens: Number(v.cacheReadInputTokens ?? 0),
      cacheCreationInputTokens: Number(v.cacheCreationInputTokens ?? 0),
      webSearchRequests: Number(v.webSearchRequests ?? 0),
      costUSD: typeof v.costUSD === "number" ? v.costUSD : null,
    };
  }
  return Object.keys(out).length ? out : null;
}

const RESULT_TEXT_MAX = 5000;

/**
 * Accumulates measurements from stream-json events and writes the transcript.
 * Both adapters feed lines into this class, so the accounting and the caps
 * behave the same for the real agent and the stub.
 *
 * Transcript line format (JSON Lines): {"t": ISO time received, "event": <agent event>}
 * or {"t":..., "raw": "<non-JSON line>"} or {"t":..., "harness": "<note>", ...}.
 */
export class StreamSession {
  private fd: number;
  private startedAt = new Date();
  private responseIds = new Set<string>();
  private responseModels = new Map<string, number>();
  private toolCalls: Record<string, number> = {};
  private fetchedUrls: string[] = [];
  private sessionId: string | null = null;
  private cliVersionObserved: string | null = null;
  private result: any = null;
  capKind: CapKind | null = null;

  get resultSeen(): boolean { return this.result !== null; }

  /**
   * Ask for a cap to end the invocation. Returns false (and records nothing) if a
   * result event already arrived or a cap is already set: a result that came
   * before any cap decides the outcome.
   */
  requestCap(kind: CapKind): boolean {
    if (this.result !== null || this.capKind) return false;
    this.capKind = kind;
    this.note("cap_reached", { kind });
    return true;
  }

  constructor(private req: InvocationRequest) {
    this.fd = fs.openSync(req.transcriptPath, "a");
    this.note("invocation_start", {
      model: req.model,
      effort: req.effort,
      resume: req.sessionId,
      maxResponses: req.maxResponses,
      wallClockMs: req.wallClockMs,
    });
  }

  private write(obj: object): void {
    fs.writeSync(this.fd, JSON.stringify({ t: new Date().toISOString(), ...obj }) + "\n");
  }

  note(harness: string, extra: object = {}): void {
    this.write({ harness, ...extra });
  }

  /** Feed one line of stdout. Returns true if the response cap is now exceeded. */
  onLine(line: string): boolean {
    if (!line.trim()) return false;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      this.write({ raw: line });
      return false;
    }
    this.write({ event: ev });
    if (typeof ev.session_id === "string") this.sessionId = ev.session_id;
    if (ev.type === "system" && ev.subtype === "init" && typeof ev.claude_code_version === "string") {
      this.cliVersionObserved = ev.claude_code_version;
    }
    if (ev.type === "assistant" && ev.message) {
      const id: string = ev.message.id ?? `noid-${this.responseIds.size}`;
      if (!this.responseIds.has(id)) {
        this.responseIds.add(id);
        const m = ev.message.model;
        if (typeof m === "string" && m !== "<synthetic>") {
          this.responseModels.set(m, (this.responseModels.get(m) ?? 0) + 1);
        }
      }
      for (const block of Array.isArray(ev.message.content) ? ev.message.content : []) {
        if (block?.type === "tool_use" && typeof block.name === "string") {
          this.toolCalls[block.name] = (this.toolCalls[block.name] ?? 0) + 1;
          if (block.name === "WebFetch" && typeof block.input?.url === "string") {
            this.fetchedUrls.push(block.input.url);
          }
        }
      }
    }
    if (ev.type === "result") this.result = ev;
    const cap = this.req.maxResponses;
    return cap !== null && this.responseIds.size > cap;
  }

  stderr(chunk: string): void {
    fs.appendFileSync(this.req.stderrPath, chunk);
  }

  finish(exit: { code: number | null; signal: string | null }): InvocationResult {
    const endedAt = new Date();
    const r = this.result;
    const modelUsage = parseModelUsage(r?.modelUsage);
    const costUsd = typeof r?.total_cost_usd === "number" ? r.total_cost_usd : null;

    let mainModel: string | null = null;
    if (modelUsage) {
      mainModel = topModel(modelUsage);
    } else if (this.responseModels.size) {
      mainModel = [...this.responseModels.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
    const modelsObserved = [...new Set([...Object.keys(modelUsage ?? {}), ...this.responseModels.keys()])].sort();

    let exitReason: ExitReason;
    if (this.capKind) exitReason = "cap_reached";
    else if (r) exitReason = r.is_error === true || (exit.code !== null && exit.code !== 0) ? "error" : "completed";
    else if (exit.signal) exitReason = "killed";
    else exitReason = "error";

    const result: InvocationResult = {
      sessionId: this.sessionId,
      exitReason,
      capKind: this.capKind,
      exitCode: exit.code,
      signal: exit.signal,
      startedAt: this.startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - this.startedAt.getTime(),
      costUsd,
      reportedCostUsd: costUsd,
      modelUsage,
      mainModel,
      modelsObserved,
      responseModels: [...this.responseModels.keys()].sort(),
      modelResponses: this.responseIds.size,
      toolCalls: this.toolCalls,
      webSearches: this.toolCalls["WebSearch"] ?? 0,
      webFetches: this.toolCalls["WebFetch"] ?? 0,
      fetchedUrls: this.fetchedUrls,
      resultSubtype: typeof r?.subtype === "string" ? r.subtype : null,
      isError: typeof r?.is_error === "boolean" ? r.is_error : null,
      resultText: typeof r?.result === "string" ? r.result.slice(0, RESULT_TEXT_MAX) : null,
      apiDurationMs: typeof r?.duration_api_ms === "number" ? r.duration_api_ms : null,
      numTurns: typeof r?.num_turns === "number" ? r.num_turns : null,
      transcriptFile: this.req.transcriptPath,
      cliVersionObserved: this.cliVersionObserved,
    };
    this.note("invocation_end", {
      exitReason, capKind: this.capKind, exitCode: exit.code, signal: exit.signal,
    });
    fs.closeSync(this.fd);
    return result;
  }
}

/** The model with the highest cost (or most output tokens if no cost was given). */
function topModel(usage: Record<string, ModelUsage>): string | null {
  return Object.entries(usage).sort(
    (a, b) => (b[1].costUSD ?? b[1].outputTokens) - (a[1].costUSD ?? a[1].outputTokens)
  )[0]?.[0] ?? null;
}

/** What the session's result event last reported: the running totals so far. */
export interface SessionTotals { costUsd: number | null; modelUsage: Record<string, ModelUsage> | null }

const USAGE_FIELDS = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens", "webSearchRequests", "costUSD"] as const;

/**
 * A resumed invocation reports the running totals of its whole session, not its
 * own (checked on CLI 2.1.323 with scripts/isolation/resume-cost-check.sh).
 * This turns the reported totals into this invocation's own, by subtracting what
 * the previous invocation of the session reported. `before` is null for the
 * first invocation. If a total went DOWN, or the previous one is unknown, the
 * CLI is not behaving as checked: the cost is set to null (missing_cost, a
 * void) and never guessed.
 */
export function toOwnUsage(res: InvocationResult, before: SessionTotals | null): InvocationResult {
  if (!before || res.costUsd === null) return res;
  const unknown = { ...res, costUsd: null, modelUsage: null };
  if (before.costUsd === null || !before.modelUsage || !res.modelUsage) return unknown;
  const EPS = 1e-9;
  if (res.costUsd < before.costUsd - EPS) return unknown;
  if (Object.keys(before.modelUsage).some((m) => !(m in res.modelUsage!))) return unknown;
  const own: Record<string, ModelUsage> = {};
  for (const [model, now] of Object.entries(res.modelUsage)) {
    const prev = before.modelUsage[model];
    const d = { ...now };
    for (const f of USAGE_FIELDS) {
      const a = now[f], b = prev ? prev[f] : 0;
      if (a === null || b === null) { d.costUSD = null; continue; }
      if (a < b - EPS) return unknown;
      d[f] = Math.max(0, a - b);
    }
    if (USAGE_FIELDS.some((f) => (d[f] ?? 0) > 0)) own[model] = d;
  }
  const hasOwn = Object.keys(own).length > 0;
  return {
    ...res,
    costUsd: Math.max(0, res.costUsd - before.costUsd),
    modelUsage: hasOwn ? own : null,
    mainModel: hasOwn ? topModel(own) : res.mainModel,
    // Models only an earlier invocation used are in the running totals but not in this one.
    modelsObserved: res.modelsObserved.filter((m) => m in own || !(m in before.modelUsage!) || res.responseModels.includes(m)),
  };
}

export function sumCosts(results: Pick<InvocationResult, "costUsd">[]): { total: number; complete: boolean } {
  let total = 0;
  let complete = true;
  for (const r of results) {
    if (r.costUsd === null) complete = false;
    else total += r.costUsd;
  }
  return { total, complete };
}
