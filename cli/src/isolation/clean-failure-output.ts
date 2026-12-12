/**
 * The fixed rule for cleaning build and test failure output before it is
 * sent back to the agent (docs/DESIGN.md section 7, docs/ISOLATION.md).
 *
 * The rule, applied in this order:
 *   1. Remove ANSI colour codes.
 *   2. Replace each known root (opts.knownRoots, longest first) with its
 *      replacement, e.g. the host workspace folder -> "/workspace".
 *   3. Replace any other absolute filesystem path, and any "~/..." path, with
 *      PATH_TOKEN. Paths under opts.keepRoots (default "/workspace", the
 *      agent's own files as it sees them) are kept. A path may contain a
 *      space when the next word continues it with a "/".
 *   4. Drop lines that only point at code: stack frames ("at ..."),
 *      Playwright attachment blocks, trace and report hints.
 *   5. For test output only: drop code-frame lines ("  29 | ...",
 *      "> 29 | ...", "     |   ^"). In test output these quote test source.
 *      Build output keeps its code frames: they quote the agent's own files.
 *   6. For test output only: drop the "[project] › file:line:col › " prefix
 *      from test titles, so the test name and its describe path remain;
 *      drop "Slow test file" lines; replace any other test file name
 *      ("x.spec.ts", "dir/x.test.js:3") with TEST_FILE_TOKEN.
 *   7. Collapse runs of blank lines to one blank line, trim the ends.
 *   8. Cut to opts.maxLength characters, keeping the first two thirds and
 *      the last third, with a marker in the middle.
 *
 * Test names and assertion messages (Expected/Received, error text, call
 * logs with request URLs) are kept.
 *
 * opts.serverLog (optional): the tail of the app server's log. It is cleaned
 * by the same rules as build output (steps 1-5 and 7; its code frames quote
 * the agent's files), cut to opts.serverLogMaxLength keeping the last two
 * thirds, and appended under SERVER_LOG_HEADER.
 */

export const PATH_TOKEN = "<path>";
export const TEST_FILE_TOKEN = "<test file>";
export const SERVER_LOG_HEADER = "--- app server log (last part) ---";

export interface CleanFailureOptions {
  /** "test" output loses code frames and test-file locations. Default "test". */
  kind?: "test" | "build";
  /** Total length of the result, marker included. Default 3000. */
  maxLength?: number;
  /** Share of maxLength kept from the start. Default 2/3. */
  headShare?: number;
  /**
   * Exact absolute paths to replace before the generic rule runs, mapped to
   * their replacement. Put the attempt workspace here mapped to ".".
   */
  knownRoots?: Record<string, string>;
  /** Absolute roots whose paths are kept as written. Default ["/workspace"]. */
  keepRoots?: string[];
  /** Tail of the app server's log, appended after cleaning. */
  serverLog?: string;
  /** Length of the cleaned server-log part. Default 1500. */
  serverLogMaxLength?: number;
}

export const DEFAULT_MAX_LENGTH = 3000;
export const DEFAULT_SERVER_LOG_MAX_LENGTH = 1500;
export const DEFAULT_KEEP_ROOTS = ["/workspace"];
export const DEFAULT_HEAD_SHARE = 2 / 3;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Absolute filesystem paths. A POSIX path counts as absolute when it starts
 * with one of these top-level folders, so API routes such as "/api/tasks"
 * in assertion messages survive. file:// URLs and Windows drive paths are
 * always replaced. The path runs until whitespace, a quote, a bracket or a
 * comma; a trailing ":line:col" is swallowed with it.
 */
const POSIX_ROOTS = [
  "Users", "home", "root", "private", "tmp", "var", "opt", "usr", "etc",
  "Volumes", "mnt", "srv", "workspace", "workspaces", "work", "app", "System",
  "Library", "nix", "snap", "dev",
];
const PATH_CHAR = String.raw`[^\s'"\`()\[\]{}<>,;]`;
// A space continues the path only if the next word does not start with "/"
// but contains one: "/Users/a b/x.ts" is one path; "/a/b.ts from x" is not.
const PATH_BODY = String.raw`(?:${PATH_CHAR}| (?=[^\s/'"\`()\[\]{}<>,;]${PATH_CHAR}*\/))*`;
const FILE_URL = new RegExp(String.raw`file:\/\/${PATH_BODY}`, "g");
const WINDOWS_PATH = new RegExp(String.raw`\b[A-Za-z]:\\${PATH_BODY}`, "g");
const POSIX_PATH = new RegExp(
  String.raw`(^|[\s'"\`(\[{=:,])\/(?:${POSIX_ROOTS.join("|")})(?:\/${PATH_BODY})?(?=$|[\s'"\`)\]},;])`,
  "gm",
);

const STACK_FRAME = /^\s*at\s+\S.*$/;
const CODE_FRAME = /^\s*>?\s*\d+\s*\|.*$/;
const CARET_LINE = /^\s*\|\s*\^*\s*$/;
const DROP_LINE = [
  /^\s*attachment #\d+:/,
  /test-results\//,
  /^\s*Usage:\s*$/,
  /npx playwright show-(trace|report)/,
  /To open last HTML report run:/,
  /^\s*─{8,}\s*$/,
  /^\s*Slow test file:/,
];
/** "[tests] › dir/file.spec.ts:24:3 › " and "file.ts:7:1 › " before a test title. */
const TEST_LOCATION = /(?:\[[^\]\n]+\]\s+›\s+)?[\w.@\/-]+\.[cm]?[jt]sx?:\d+(?::\d+)?\s+›\s+/g;
const TRAILING_RULE = /\s+─{3,}\s*$/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceKnownRoots(text: string, roots: Record<string, string>): string {
  const entries = Object.entries(roots)
    .filter(([from]) => from.length > 1)
    .sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [from, to] of entries) {
    const trimmed = from.replace(/\/+$/, "");
    out = out.replace(new RegExp(escapeRegExp(trimmed) + "(?=/|\\b|$)", "g"), to);
    out = out.replace(new RegExp("file://" + escapeRegExp(to), "g"), to);
  }
  return out;
}

const HOME_PATH = new RegExp(String.raw`(^|[\s'"\`(\[{=:,])~\/${PATH_BODY}`, "gm");
const TEST_FILE = /(?:[\w.@-]+\/)*[\w.@-]+\.(?:spec|test)\.[cm]?[jt]sx?(?::\d+(?::\d+)?)?/g;

export function replaceAbsolutePaths(text: string, keepRoots: string[] = DEFAULT_KEEP_ROOTS): string {
  const keep = keepRoots.map((r) => r.replace(/\/+$/, ""));
  const kept = (p: string) => keep.some((r) => p === r || p.startsWith(r + "/"));
  return text
    .replace(FILE_URL, PATH_TOKEN)
    .replace(WINDOWS_PATH, PATH_TOKEN)
    .replace(HOME_PATH, (_m, lead: string) => lead + PATH_TOKEN)
    .replace(POSIX_PATH, (m, lead: string) => (kept(m.slice(lead.length)) ? m : lead + PATH_TOKEN));
}

/** Head-weighted cut. The result is never longer than maxLength. */
export function truncateHeadWeighted(text: string, maxLength: number, headShare = DEFAULT_HEAD_SHARE): string {
  if (text.length <= maxLength) return text;
  const cut = text.length; // upper bound for the marker's digit count
  const marker = `\n\n[... ${cut} characters cut ...]\n\n`;
  const room = Math.max(0, maxLength - marker.length);
  const headSize = Math.floor(room * headShare);
  const tailSize = room - headSize;
  const removed = text.length - headSize - tailSize;
  const finalMarker = `\n\n[... ${removed} characters cut ...]\n\n`;
  const pad = marker.length - finalMarker.length; // digits can only shrink
  return text.slice(0, headSize + pad) + finalMarker + (tailSize > 0 ? text.slice(-tailSize) : "");
}

function cleanBody(text: string, kind: "test" | "build", opts: CleanFailureOptions): string {
  let out = text.replace(ANSI, "").replace(/\r\n?/g, "\n");
  if (opts.knownRoots) out = replaceKnownRoots(out, opts.knownRoots);
  out = replaceAbsolutePaths(out, opts.keepRoots ?? DEFAULT_KEEP_ROOTS);

  const kept: string[] = [];
  for (const raw of out.split("\n")) {
    let line = raw;
    if (STACK_FRAME.test(line)) continue;
    if (DROP_LINE.some((re) => re.test(line))) continue;
    if (kind === "test") {
      if (CODE_FRAME.test(line) || CARET_LINE.test(line)) continue;
      line = line.replace(TEST_LOCATION, "").replace(TRAILING_RULE, "").replace(TEST_FILE, TEST_FILE_TOKEN);
    }
    kept.push(line.replace(/\s+$/, ""));
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function cleanFailureOutput(text: string, opts: CleanFailureOptions = {}): string {
  const kind = opts.kind ?? "test";
  const main = truncateHeadWeighted(cleanBody(text, kind, opts), opts.maxLength ?? DEFAULT_MAX_LENGTH, opts.headShare ?? DEFAULT_HEAD_SHARE);
  if (opts.serverLog === undefined || !opts.serverLog.trim()) return main;
  const log = truncateHeadWeighted(cleanBody(opts.serverLog, "build", opts), opts.serverLogMaxLength ?? DEFAULT_SERVER_LOG_MAX_LENGTH, 1 / 3);
  return `${main}\n\n${SERVER_LOG_HEADER}\n${log}`;
}
