/**
 * Sessions and sentinel flagging (docs/DESIGN.md §6).
 *
 * A running session opens with one sentinel attempt (Drizzle ORM, task 1) and closes with another. Sentinel k is
 * stored at drizzle/task1/rep<1000+k>. Session s opens with sentinel 2s-1 and closes with sentinel 2s.
 *
 * A session is flagged if either of its sentinels' cost is below half or above twice the median cost of all
 * sentinels. Sentinel cost is `outcome.costUsd` of the sentinel's latest non-void record: the attempt's total cost,
 * whether or not it passed (a sentinel is not part of the analysis, so cost to pass is not used).
 */
import { SENTINEL_HIGH, SENTINEL_LOW, SENTINEL_REP_BASE } from "./constants.js";
import type { LoadedAttempt } from "./records.js";
import { median } from "./stats.js";

export interface SentinelInfo {
  k: number;
  rep: number;
  attemptId: string | null;
  /** Earliest startedAt across every record in the sentinel's directory, voided ones included. */
  firstStartedAt: string | null;
  /** startedAt of the latest record. */
  startedAt: string | null;
  /** outcome.costUsd of the latest record, if it is not void. Null if void, missing or unreported. */
  cost: number | null;
  void: boolean;
}

export interface Session {
  session: number;
  open: SentinelInfo | null;
  close: SentinelInfo | null;
  /** Start: the opening sentinel's firstStartedAt. End: the closing sentinel's startedAt, or null if not closed. */
  start: string | null;
  end: string | null;
  flagged: boolean;
  reasons: string[];
  /** Scheduled slots (tool/taskN/repR) whose latest record started inside the session. */
  slots: string[];
}

export interface SentinelReport {
  median: number | null;
  low: number | null;
  high: number | null;
  sentinels: SentinelInfo[];
  sessions: Session[];
  flagged: number[];
  /** Latest records of scheduled slots that started outside every session. */
  outsideSessions: string[];
}

/**
 * @param sentinelAttempts every loaded sentinel attempt (latest and previous)
 * @param isVoid void judgement of one attempt
 * @param mainAttempts latest records of the scheduled slots, for assigning them to sessions
 */
export function analyseSentinels(
  sentinelAttempts: LoadedAttempt[],
  isVoid: (a: LoadedAttempt) => boolean,
  mainAttempts: LoadedAttempt[],
): SentinelReport {
  const byRep = new Map<number, LoadedAttempt[]>();
  for (const a of sentinelAttempts) byRep.set(a.rep, [...(byRep.get(a.rep) ?? []), a]);
  const sentinels: SentinelInfo[] = [...byRep.keys()].sort((a, b) => a - b).map((rep) => {
    const all = byRep.get(rep)!;
    const latest = all.find((a) => a.latest) ?? null;
    const starts = all.map((a) => a.record.startedAt).filter(Boolean).sort();
    const v = latest ? isVoid(latest) : true;
    return {
      k: rep - SENTINEL_REP_BASE,
      rep,
      attemptId: latest?.record.attemptId ?? null,
      firstStartedAt: starts[0] ?? null,
      startedAt: latest?.record.startedAt ?? null,
      cost: latest && !v ? latest.record.outcome?.costUsd ?? null : null,
      void: v,
    };
  });

  const costs = sentinels.filter((s) => !s.void && s.cost !== null).map((s) => s.cost!);
  const med = costs.length > 0 ? median(costs) : null;
  const low = med === null ? null : SENTINEL_LOW * med;
  const high = med === null ? null : SENTINEL_HIGH * med;

  const byK = new Map(sentinels.map((s) => [s.k, s]));
  const maxK = sentinels.reduce((m, s) => Math.max(m, s.k), 0);
  const sessions: Session[] = [];
  for (let s = 1; 2 * s - 1 <= maxK; s++) {
    const open = byK.get(2 * s - 1) ?? null;
    const close = byK.get(2 * s) ?? null;
    const reasons: string[] = [];
    for (const [role, sen] of [["opening", open], ["closing", close]] as const) {
      if (!sen) { reasons.push(`${role} sentinel missing`); continue; }
      if (sen.void) { reasons.push(`${role} sentinel ${sen.k} is void (not yet re-run)`); continue; }
      if (sen.cost === null) { reasons.push(`${role} sentinel ${sen.k} has no cost`); continue; }
      if (low !== null && sen.cost < low) reasons.push(`${role} sentinel ${sen.k} cost ${sen.cost.toFixed(4)} is below half the median (${low.toFixed(4)})`);
      if (high !== null && sen.cost > high) reasons.push(`${role} sentinel ${sen.k} cost ${sen.cost.toFixed(4)} is above twice the median (${high.toFixed(4)})`);
    }
    sessions.push({
      session: s, open, close,
      start: open?.firstStartedAt ?? null,
      end: close?.startedAt ?? null,
      flagged: reasons.length > 0,
      reasons,
      slots: [],
    });
  }

  const outsideSessions: string[] = [];
  for (const a of mainAttempts) {
    const t = a.record.startedAt;
    const key = `${a.tool}/task${a.task}/rep${a.rep}`;
    const s = sessions.find((x) => x.start !== null && t >= x.start && (x.end === null || t <= x.end));
    if (s) s.slots.push(key);
    else outsideSessions.push(key);
  }
  return { median: med, low, high, sentinels, sessions, flagged: sessions.filter((s) => s.flagged).map((s) => s.session), outsideSessions };
}
