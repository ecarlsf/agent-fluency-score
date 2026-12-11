/**
 * The fixed rule for cleaning build and test failure output before it is
 * sent back to the agent (docs/DESIGN.md section 7, docs/ISOLATION.md).
 *
 * The rule, applied in this order:
 *   1. Remove ANSI colour codes.
 *   2. Replace each known root (opts.knownRoots, longest first) with its
 *      replacement token. The workspace root becomes ".".
 *   3. Replace any other absolute filesystem path with PATH_TOKEN.
 *   4. Drop lines that only point at code: stack frames ("at ..."),
 *      Playwright attachment blocks, trace and report hints.
 *   5. For test output only: drop code-frame lines ("  29 | ...",
 *      "> 29 | ...", "     |   ^"). In test output these quote test source.
 *      Build output keeps its code frames: they quote the agent's own files.
 *   6. For test output only: drop the "[project] › file:line:col › " prefix
 *      from test titles, so the test name and its describe path remain.
 *   7. Collapse runs of blank lines to one blank line, trim the ends.
 *   8. Cut to opts.maxLength characters, keeping the first two thirds and
 *      the last third, with a marker in the middle.
 *
 * Test names and assertion messages (Expected/Received, error text, call
 * logs with request URLs) are kept.
 */

export const PATH_TOKEN = "<path>";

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
}

export const DEFAULT_MAX_LENGTH = 3000;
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
const PATH_BODY = String.raw`[^\s'"\`()\[\]{}<>,;]*`;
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

export function replaceAbsolutePaths(text: string): string {
  return text
    .replace(FILE_URL, PATH_TOKEN)
    .replace(WINDOWS_PATH, PATH_TOKEN)
    .replace(POSIX_PATH, (_m, lead: string) => lead + PATH_TOKEN);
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

export function cleanFailureOutput(text: string, opts: CleanFailureOptions = {}): string {
  const kind = opts.kind ?? "test";
  const maxLength = opts.maxLength ?? DEFAULT_MAX_LENGTH;

  let out = text.replace(ANSI, "").replace(/\r\n?/g, "\n");
  if (opts.knownRoots) out = replaceKnownRoots(out, opts.knownRoots);
  out = replaceAbsolutePaths(out);

  const kept: string[] = [];
  for (const raw of out.split("\n")) {
    let line = raw;
    if (STACK_FRAME.test(line)) continue;
    if (DROP_LINE.some((re) => re.test(line))) continue;
    if (kind === "test") {
      if (CODE_FRAME.test(line) || CARET_LINE.test(line)) continue;
      line = line.replace(TEST_LOCATION, "").replace(TRAILING_RULE, "");
    }
    kept.push(line.replace(/\s+$/, ""));
  }

  out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return truncateHeadWeighted(out, maxLength, opts.headShare ?? DEFAULT_HEAD_SHARE);
}
