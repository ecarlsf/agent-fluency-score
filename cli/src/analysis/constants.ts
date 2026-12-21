/**
 * Fixed values of the study (docs/DESIGN.md §3, §6, §8, §9).
 * Every number here is part of the pre-registered analysis. Changing one after the freeze is a deviation.
 */

/** The four tools, in the fixed order used wherever an order is needed (schedule, tables, random draws). */
export const TOOLS = ["prisma", "drizzle", "kysely", "typeorm"] as const;
export type Tool = (typeof TOOLS)[number];

/** The tool under test and its three comparators (§2, §9). */
export const PRIMARY_TOOL: Tool = "typeorm";
export const COMPARATORS: Tool[] = ["prisma", "drizzle", "kysely"];

export const TASKS = [1, 2, 3, 4, 5] as const;
export const REPS = [1, 2, 3, 4, 5] as const;
export const BLOCKS = 5;
export const CATEGORY = "orm";

/** Sentinel attempt (§6): Drizzle ORM, task 1. Sentinel runs use repetition numbers from SENTINEL_REP_BASE + 1 up. */
export const SENTINEL = { tool: "drizzle" as Tool, task: 1 };
/**
 * Sentinel k (1, 2, 3, ...) is written to rep<SENTINEL_REP_BASE + k>. Session s opens with sentinel 2s-1 and closes
 * with sentinel 2s. The harness accepts any positive repetition number, so sentinels never share a directory with
 * the 100 scheduled attempts (reps 1 to 5).
 */
export const SENTINEL_REP_BASE = 1000;

/** The pinned model (§3). */
export const PINNED_MODEL = "claude-opus-5-5";

/** Settings of every study attempt (§3, §8). The study runner passes them; they are not options. */
export const PINNED_EFFORT = "high";
export const MAX_RESPONSES = 92;
export const WALL_CLOCK_MINUTES = 45;
/** The study runner ends the session when any usage window is this full. */
export const UTILIZATION_STOP = 0.9;
/** A session with no attempt for longer than this is closed before anything else runs (§6). */
export const SESSION_IDLE_MS = 60 * 60 * 1000;

/** Void rule: more than this many milliseconds with no transcript line while an invocation is open (§6). */
export const SILENCE_LIMIT_MS = 5 * 60 * 1000;

/** §9 */
export const ALPHA = 0.05;
export const LARGE_GAP_RATIO = 1.5;
export const BOOTSTRAP_RESAMPLES = 10_000;
export const INTERVAL_LEVEL = 0.95;
/** Seed of the bootstrap. Fixed here so every run of the report gives the same interval. */
export const BOOTSTRAP_SEED = 20_230_023;
/** Exact permutation distributions are used when every stratum has at most this many label assignments. */
export const EXACT_LIMIT_PER_STRATUM = 1_000_000;
/** Otherwise: this many random relabellings, from this seed. Never needed with the planned 5 + 5 per stratum. */
export const MONTE_CARLO_PERMUTATIONS = 100_000;
export const MONTE_CARLO_SEED = 20_230_024;

/** Sentinel flag rule (§6): below half or above twice the median of all sentinels. */
export const SENTINEL_LOW = 0.5;
export const SENTINEL_HIGH = 2;

/** npm packages that count as each tool. Same list as cli/src/harness/toolcheck.ts in the harness. */
export const TOOL_PACKAGES: Record<Tool, string[]> = {
  prisma: ["@prisma/client", "prisma"],
  drizzle: ["drizzle-orm", "drizzle-kit"],
  kysely: ["kysely"],
  typeorm: ["typeorm"],
};

/** Names as each tool writes it (§4). For reports only. */
export const TOOL_NAMES: Record<Tool, string> = {
  prisma: "Prisma",
  drizzle: "Drizzle ORM",
  kysely: "Kysely",
  typeorm: "TypeORM",
};

export function isTool(x: string): x is Tool {
  return (TOOLS as readonly string[]).includes(x);
}
