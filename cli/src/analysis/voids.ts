/**
 * Void classification (docs/DESIGN.md §6, §7, §8). Pure: reads one record and its transcripts, returns reasons.
 * An empty list means the attempt is not void. A void is never a non-pass: it is re-run.
 *
 * Each rule names the record fields it reads. docs/ANALYSIS.md repeats this list.
 */
import { PINNED_MODEL, SILENCE_LIMIT_MS } from "./constants.js";
import type { AttemptFields, Transcripts } from "./records.js";

export type VoidRule =
  | "service_error"      // §6 rule 1
  | "silence"            // §6 rule 2
  | "wrong_model"        // §6 rule 3
  | "isolation"          // §6 rule 4, §7
  | "harness_failure"    // §6 rule 5
  | "invocation_fault";  // §6 as amended: a failure that is not the agent's own

/** Every rule, in the order reasons are listed. */
export const VOID_RULES: VoidRule[] = ["service_error", "silence", "wrong_model", "isolation", "harness_failure", "invocation_fault"];

export interface VoidReason {
  rule: VoidRule;
  detail: string;
}

/**
 * Text that marks a rate-limit or service error in a result event's text. Matched case-insensitively against
 * `invocations[].resultText`, and only when that invocation's result says it is an error (`isError === true`).
 * An agent that merely writes "rate limit" in a successful final message is not matched.
 */
export const SERVICE_ERROR_PATTERNS: RegExp[] = [
  /rate[ _-]?limit/i,
  /usage limit/i,
  /too many requests/i,
  /overloaded/i,
  /API Error/i,
  /internal server error/i,
  /service unavailable/i,
];

/** True if `model` is the pinned model id, or the pinned id followed by a date suffix such as -20261101. */
export function isPinnedModel(model: string, pinned = PINNED_MODEL): boolean {
  return model === pinned || new RegExp(`^${pinned.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{8}$`).test(model);
}

export interface VoidOptions {
  pinnedModel?: string;
  silenceLimitMs?: number;
}

/**
 * Rule 1. Reads invocations[].isError and invocations[].resultText.
 */
function serviceError(r: AttemptFields): VoidReason[] {
  const out: VoidReason[] = [];
  for (const inv of r.invocations ?? []) {
    if (inv.isError !== true || !inv.resultText) continue;
    const hit = SERVICE_ERROR_PATTERNS.find((re) => re.test(inv.resultText!));
    if (hit) out.push({ rule: "service_error", detail: `invocation ${inv.index}: result is an error matching ${hit}` });
  }
  return out;
}

/**
 * Rule 2. Reads invocations[].transcriptFile and the lines of that file: each line's `t`, and the harness lines
 * `invocation_start` and `invocation_end`.
 * An invocation is open from its invocation_start line to its invocation_end line (or to the last line, if the end
 * line is missing). Any line counts as an event. A gap of more than 5 minutes between consecutive lines while
 * open voids the attempt. A missing transcript file is a harness failure (rule 5), since the harness must write it.
 */
function silence(r: AttemptFields, transcripts: Transcripts, limitMs: number): VoidReason[] {
  const out: VoidReason[] = [];
  for (const inv of r.invocations ?? []) {
    const lines = transcripts.get(inv.transcriptFile);
    if (lines === undefined || lines === null) {
      out.push({ rule: "harness_failure", detail: `invocation ${inv.index}: transcript ${inv.transcriptFile} is missing` });
      continue;
    }
    const timed = lines.filter((l) => l.tMs !== null);
    let open = timed.length > 0 && timed[0].harness !== "invocation_start"; // no start line: open from the first line
    let last: number | null = open ? timed[0].tMs : null;
    let worst = 0;
    for (const l of timed) {
      if (l.harness === "invocation_start") { open = true; last = l.tMs; continue; }
      if (open && last !== null) worst = Math.max(worst, l.tMs! - last);
      last = l.tMs;
      if (l.harness === "invocation_end") open = false;
    }
    if (worst > limitMs) {
      out.push({ rule: "silence", detail: `invocation ${inv.index}: ${Math.round(worst / 1000)} s with no transcript line while open` });
    }
  }
  return out;
}

/**
 * Rule 3. Reads model.observed (the attempt's main model) and invocations[].mainModel (each invocation's main
 * model). Void if either names a model other than the pinned one. A dated id of the pinned model is accepted.
 * A null main model (no usage reported, no assistant event) does not void by this rule.
 */
function wrongModel(r: AttemptFields, pinned: string): VoidReason[] {
  const out: VoidReason[] = [];
  const main = r.model?.observed ?? null;
  if (main !== null && !isPinnedModel(main, pinned)) out.push({ rule: "wrong_model", detail: `attempt main model ${main}, pinned ${pinned}` });
  for (const inv of r.invocations ?? []) {
    if (inv.mainModel !== null && inv.mainModel !== undefined && !isPinnedModel(inv.mainModel, pinned)) {
      out.push({ rule: "wrong_model", detail: `invocation ${inv.index} main model ${inv.mainModel}, pinned ${pinned}` });
    }
  }
  return out;
}

/**
 * Rule 4. Reads isolation.checks.voids, isolation.checks (null), isolation.testDefault and isolation.preflightOk.
 * Every entry of checks.voids is a void. checks being null on a finished attempt means the isolation finish step
 * never ran, so the checks were not applied. testDefault true means the attempt ran with no isolation at all.
 */
function isolation(r: AttemptFields): VoidReason[] {
  const out: VoidReason[] = [];
  const iso = r.isolation;
  if (!iso) return [{ rule: "isolation", detail: "no isolation section in the record" }];
  if (iso.testDefault) out.push({ rule: "isolation", detail: `ran with the host test implementation (${iso.name}), no isolation` });
  if (iso.preflightOk === false) out.push({ rule: "isolation", detail: "isolation pre-flight failed" });
  if (iso.checks === null) {
    if (r.status === "finished") out.push({ rule: "isolation", detail: "isolation checks missing (finish step did not run)" });
  } else {
    for (const v of iso.checks.voids ?? []) out.push({ rule: "isolation", detail: v });
    if (iso.checks.error) out.push({ rule: "harness_failure", detail: `isolation finish step failed: ${iso.checks.error}` });
  }
  return out;
}

/**
 * Rule 5. Reads status, outcome.harnessError, outcome.endReason, harnessError, verifications[].harnessFault.
 * A record still at "running" belongs to an attempt that crashed or was killed from outside (RUN_LOG_FORMAT.md).
 */
function harnessFailure(r: AttemptFields): VoidReason[] {
  const out: VoidReason[] = [];
  if (r.status !== "finished") out.push({ rule: "harness_failure", detail: `record status is ${r.status}` });
  if (r.outcome?.harnessError) out.push({ rule: "harness_failure", detail: "outcome.harnessError is true" });
  else if (r.outcome?.endReason === "harness_error") out.push({ rule: "harness_failure", detail: "endReason is harness_error" });
  else if (r.harnessError) out.push({ rule: "harness_failure", detail: "harnessError is set" });
  if ((r.verifications ?? []).some((v) => v.harnessFault) && !r.outcome?.harnessError) {
    out.push({ rule: "harness_failure", detail: "a verification reports harnessFault" });
  }
  return out;
}

/**
 * Rule 6 (design as amended). The agent is not charged for a failure that is not its own.
 * Reads invocations[].exitReason, invocations[].capKind, invocations[].resultSubtype, invocations[].isError,
 * and outcome.endReason.
 *  - An invocation that ended with exitReason "error" or "killed" and no result event (resultSubtype and isError
 *    both null, as RUN_LOG_FORMAT.md writes them when no result event arrived), unless a cap was reached
 *    (capKind not null), is a void.
 *  - outcome.endReason "no_session" (completed but no session id to resume) or "missing_cost" (completed but no
 *    cost reported) is a void.
 * Non-passes are left: a cap reached, or verification failing after a completed invocation.
 */
function invocationFault(r: AttemptFields): VoidReason[] {
  const out: VoidReason[] = [];
  for (const inv of r.invocations ?? []) {
    const noResult = inv.resultSubtype === null && inv.isError === null;
    if ((inv.exitReason === "error" || inv.exitReason === "killed") && noResult && inv.capKind === null) {
      out.push({ rule: "invocation_fault", detail: `invocation ${inv.index} ended ${inv.exitReason} with no result event and no cap` });
    }
  }
  const er = r.outcome?.endReason;
  if (er === "no_session" || er === "missing_cost") out.push({ rule: "invocation_fault", detail: `endReason is ${er}` });
  return out;
}

/** All void reasons for one attempt, in rule order. Empty: not void. */
export function classifyVoid(r: AttemptFields, transcripts: Transcripts, opts: VoidOptions = {}): VoidReason[] {
  const pinned = opts.pinnedModel ?? PINNED_MODEL;
  const limit = opts.silenceLimitMs ?? SILENCE_LIMIT_MS;
  const reasons = [
    ...serviceError(r),
    ...silence(r, transcripts, limit),
    ...wrongModel(r, pinned),
    ...isolation(r),
    ...harnessFailure(r),
    ...invocationFault(r),
  ];
  return reasons.sort((a, b) => VOID_RULES.indexOf(a.rule) - VOID_RULES.indexOf(b.rule));
}
