/**
 * Reading attempt records from runs/v2 (format: docs/RUN_LOG_FORMAT.md, schemaVersion 1).
 *
 * The analysis reads only the fields typed below. Every field it reads is listed in docs/ANALYSIS.md.
 * The harness's own type (cli/src/harness/record.ts) is not imported, so this code does not depend on harness code.
 */
import fs from "fs";
import path from "path";
import { CATEGORY, SENTINEL, SENTINEL_REP_BASE, isTool, type Tool } from "./constants.js";

export interface InvocationFields {
  index: number;
  kind: "initial" | "recovery";
  exitReason: "completed" | "cap_reached" | "killed" | "error";
  capKind: "responses" | "wallclock" | null;
  costUsd: number | null;
  modelUsage: Record<string, {
    inputTokens: number; outputTokens: number; cacheReadInputTokens: number;
    cacheCreationInputTokens: number; webSearchRequests: number; costUSD: number | null;
  }> | null;
  mainModel: string | null;
  durationMs: number;
  resultSubtype: string | null;
  isError: boolean | null;
  resultText: string | null;
  transcriptFile: string;
}

export interface AttemptFields {
  schemaVersion: number;
  status: "running" | "finished";
  attemptId: string;
  category: string;
  tool: string;
  task: number;
  rep: number;
  startedAt: string;
  endedAt: string | null;
  model: { requested: string; observed: string | null; allObserved: string[] };
  agent: { adapter: string; cliVersion: string | null; effort: string | null };
  isolation: {
    name: string;
    testDefault: boolean;
    preflightOk: boolean | null;
    checks: { voids: string[]; report: unknown; savedWorkspace: string | null; error?: string } | null;
  };
  invocations: InvocationFields[];
  verifications: { afterInvocation: number; passed: boolean; harnessFault: boolean }[];
  outcome: {
    unaided: "pass" | "fail" | null;
    recovered: "pass" | "fail" | "n/a" | null;
    cyclesUsed: number;
    passed: boolean | null;
    costUsd: number | null;
    costComplete: boolean | null;
    costToPass: number | null;
    endReason: string | null;
    harnessError: boolean;
  };
  totals: {
    modelResponses: number;
    webSearches: number;
    webFetches: number;
    tokensByModel: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>;
    agentWallMs: number;
    attemptWallMs: number;
  };
  harnessError: string | null;
  installedVersions: {
    dependencies: Record<string, { declared: string; locked: string | null }>;
    devDependencies: Record<string, { declared: string; locked: string | null }>;
  } | null;
}

/** One line of a transcript-inv<K>.jsonl file, with its time parsed. Lines that are not JSON keep `bad: true`. */
export interface TranscriptLine {
  tMs: number | null;
  harness?: string;
  event?: unknown;
  raw?: string;
  bad?: boolean;
}

/** Transcripts of one attempt, keyed by file name. A missing file maps to null. */
export type Transcripts = Map<string, TranscriptLine[] | null>;

export interface LoadedAttempt {
  record: AttemptFields;
  /** Directory holding attempt.json and the transcripts. */
  dir: string;
  /** True for rep<R>/attempt.json, false for rep<R>/previous/<id>/attempt.json. */
  latest: boolean;
  tool: Tool;
  task: number;
  rep: number;
  sentinel: boolean;
}

export function parseTranscript(text: string): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const o = JSON.parse(line);
      const tMs = typeof o.t === "string" ? Date.parse(o.t) : NaN;
      out.push({ tMs: Number.isFinite(tMs) ? tMs : null, harness: o.harness, event: o.event, raw: o.raw });
    } catch {
      out.push({ tMs: null, bad: true });
    }
  }
  return out;
}

export function readTranscripts(attempt: { record: AttemptFields; dir: string }): Transcripts {
  const m: Transcripts = new Map();
  for (const inv of attempt.record.invocations ?? []) {
    const p = path.join(attempt.dir, inv.transcriptFile);
    m.set(inv.transcriptFile, fs.existsSync(p) ? parseTranscript(fs.readFileSync(p, "utf-8")) : null);
  }
  return m;
}

function readJson(p: string): AttemptFields {
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

/**
 * Every attempt under <runsRoot>/orm/<tool>/task<N>/rep<R>/, latest and previous.
 * Directories that do not follow the layout are returned in `ignored` and never analysed.
 */
export function loadRuns(runsRoot: string): { attempts: LoadedAttempt[]; ignored: string[] } {
  const attempts: LoadedAttempt[] = [];
  const ignored: string[] = [];
  const catDir = path.join(runsRoot, CATEGORY);
  if (!fs.existsSync(catDir)) return { attempts, ignored };
  for (const toolName of fs.readdirSync(catDir).sort()) {
    const toolDir = path.join(catDir, toolName);
    if (!fs.statSync(toolDir).isDirectory()) continue;
    if (!isTool(toolName)) { ignored.push(toolDir); continue; }
    for (const taskName of fs.readdirSync(toolDir).sort()) {
      const tm = /^task(\d+)$/.exec(taskName);
      const taskDir = path.join(toolDir, taskName);
      if (!tm) { ignored.push(taskDir); continue; }
      for (const repName of fs.readdirSync(taskDir).sort()) {
        const rm = /^rep(\d+)$/.exec(repName);
        const repDir = path.join(taskDir, repName);
        if (!rm) { ignored.push(repDir); continue; }
        const task = Number(tm[1]);
        const rep = Number(rm[1]);
        const sentinel = toolName === SENTINEL.tool && task === SENTINEL.task && rep > SENTINEL_REP_BASE;
        const base = { tool: toolName, task, rep, sentinel };
        const latestFile = path.join(repDir, "attempt.json");
        if (fs.existsSync(latestFile)) attempts.push({ ...base, record: readJson(latestFile), dir: repDir, latest: true });
        const prevDir = path.join(repDir, "previous");
        if (fs.existsSync(prevDir)) {
          for (const id of fs.readdirSync(prevDir).sort()) {
            const f = path.join(prevDir, id, "attempt.json");
            if (fs.existsSync(f)) attempts.push({ ...base, record: readJson(f), dir: path.join(prevDir, id), latest: false });
          }
        }
      }
    }
  }
  return { attempts, ignored };
}

export const slotKey = (tool: string, task: number, rep: number) => `${tool}/task${task}/rep${rep}`;
