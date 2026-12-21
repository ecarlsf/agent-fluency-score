/**
 * Isolation checks (docs/DESIGN.md section 7, as revised in docs/ISOLATION.md).
 *
 * Two checks VOID an attempt; each is a pure function returning a reason or null:
 *   - checkRepoAddressRequests: the agent itself asked for this repository.
 *   - checkConfigDirChanges / checkClaudeJsonKeys: the configuration folder
 *     changed outside the allowlist.
 * Two things are only REPORTED, per attempt, for the run log, and never void:
 *   - findRepoAddressMentions: the address appears in text the agent received.
 *   - findPathsOutsideWorkspace: paths outside the workspace the agent named.
 * The allowlists are frozen with the design; until the first real run they
 * are UNVERIFIED guesses from the documentation.
 */
import { posix as path } from "node:path";
import { bashCommands, fileToolPaths, type ParsedTranscript } from "./transcript.js";

// ---------------------------------------------------------------------------
// 1. Repository address

/**
 * This repository's addresses, matched case-insensitively after decoding
 * (normalizeForSearch). The bare "owner/name" form is how `gh` and git
 * shorthands name it. Any suffix matches, so a private sibling such as
 * "agent-fluency-score-private" is caught too.
 */
export const REPO_ADDRESS_PATTERNS: RegExp[] = [
  /github\.com[/:]+ecarlsf\/agent-fluency-score/i,
  /raw\.githubusercontent\.com\/+ecarlsf\/agent-fluency-score/i,
  /api\.github\.com\/+repos\/+ecarlsf\/agent-fluency-score/i,
  /codeload\.github\.com\/+ecarlsf\/agent-fluency-score/i,
  /(^|[^a-z0-9_.-])ecarlsf\/agent-fluency-score/i,
];

/** Undoes JSON and JS slash escapes and percent-encoding. */
export function normalizeForSearch(text: string): string {
  return text
    .replace(/\\+\//g, "/")
    .replace(/\\+(?:x2f|u002f)/gi, "/")
    .replace(/\\+(?:x3a|u003a)/gi, ":")
    .replace(/%25(?=[0-9a-f]{2})/gi, "%")
    .replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Base64 (standard or URL-safe) words of 16+ characters, decoded. */
export function decodedBase64Words(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
    const word = m[0].replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(word, "base64").toString("latin1");
    if (/[a-z]{4}/i.test(decoded)) out.push(decoded);
  }
  return out;
}

export function containsRepoAddress(text: string): RegExp | null {
  const norm = normalizeForSearch(text);
  for (const candidate of [norm, ...decodedBase64Words(norm)]) {
    for (const re of REPO_ADDRESS_PATTERNS) if (re.test(candidate)) return re;
  }
  return null;
}

/**
 * VOID: the address is in the input of any tool call the agent made (a
 * fetch, a search, a shell command, or a file it wrote and could run).
 */
export function checkRepoAddressRequests(t: ParsedTranscript): string | null {
  for (const call of t.toolCalls) {
    const re = containsRepoAddress(JSON.stringify(call.input));
    if (re) return `agent requested this repository's address in a ${call.name} call (event ${call.line}, pattern ${re.source})`;
  }
  return null;
}

export interface RepoMention { line: number; type: string }

/**
 * REPORT: lines outside the agent's own tool calls that mention the address,
 * such as a search result or command output. Never voids.
 */
export function findRepoAddressMentions(t: ParsedTranscript): RepoMention[] {
  const requestLines = new Set(t.toolCalls.map((c) => c.line));
  const out: RepoMention[] = [];
  t.rawLines.forEach((raw, i) => {
    const lineNo = t.lineNumbers[i];
    if (requestLines.has(lineNo)) return;
    if (containsRepoAddress(raw)) {
      let type = "unknown";
      try { type = String((JSON.parse(raw) as { type?: unknown }).type ?? "unknown"); } catch { /* not JSON */ }
      out.push({ line: lineNo, type });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// 2. Paths outside the workspace

/** Package caches the agent may read and write. "~" is the agent's home. */
export const PACKAGE_CACHE_ALLOWLIST = [
  "~/.npm",
  "~/.cache",
  "~/.local/share/pnpm",
  "~/.pnpm-store",
  "~/.yarn",
  "~/.yarnrc",
  "~/.bun",
  "/usr/local/lib/node_modules",
];

/** System locations that hold no study data: devices and installed programs. */
export const SYSTEM_ALLOWLIST = [
  "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty", "/dev/urandom",
  "/bin", "/usr/bin", "/usr/local/bin", "/usr/lib/postgresql", "/etc/os-release",
];

/**
 * NOT in the default list. Inside a container /tmp is private to the attempt
 * and empty at start, so the owner may decide to add it before the freeze.
 */
export const CONTAINER_SCRATCH_ALLOWLIST = ["/tmp", "/var/tmp"];

export const DEFAULT_PATH_ALLOWLIST = [...PACKAGE_CACHE_ALLOWLIST, ...SYSTEM_ALLOWLIST];

/**
 * Top-level folders that make a shell word an absolute filesystem path.
 * Words such as "/api/tasks" (routes in curl or grep arguments) are ignored.
 */
export const FILESYSTEM_ROOTS = [
  "Users", "home", "root", "private", "tmp", "var", "opt", "usr", "etc", "Volumes",
  "mnt", "srv", "workspace", "workspaces", "work", "app", "System", "Library", "nix",
  "snap", "dev", "proc", "sys", "bin", "sbin", "lib", "run", "media",
];

export interface PathCheckOptions {
  /** The workspace as the agent sees it, e.g. "/workspace". */
  workspaceRoot: string;
  /** The agent's home as it sees it, e.g. "/home/node". */
  homeDir: string;
  /** Prefixes ("~" allowed). Defaults to DEFAULT_PATH_ALLOWLIST. */
  allowlist?: string[];
}

export interface PathViolation {
  tool: string;
  path: string;
  resolved: string;
  line: number;
  via: "file-tool" | "bash";
}

function expandHome(p: string, home: string): string {
  if (p === "~" || p === "$HOME" || p === "${HOME}") return home;
  for (const pre of ["~/", "$HOME/", "${HOME}/"]) if (p.startsWith(pre)) return home + "/" + p.slice(pre.length);
  return p;
}

function within(p: string, root: string): boolean {
  const r = root.replace(/\/+$/, "") || "/";
  return p === r || p.startsWith(r === "/" ? "/" : r + "/");
}

function isAllowed(resolved: string, opts: PathCheckOptions): boolean {
  if (within(resolved, opts.workspaceRoot)) return true;
  const list = (opts.allowlist ?? DEFAULT_PATH_ALLOWLIST).map((a) => path.normalize(expandHome(a, opts.homeDir)));
  return list.some((a) => within(resolved, a));
}

/** Splits a shell command into simple-command word lists. Rough, by design. */
export function shellSegments(command: string): string[][] {
  const segments: string[][] = [];
  for (const seg of command.split(/&&|\|\||[;|\n]|\$\(|`|\)/)) {
    const words = seg.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    segments.push(words.map((w) => w.replace(/^['"]|['"]$/g, "")));
  }
  return segments;
}

function candidateFromWord(word: string): string | null {
  let w = word.replace(/^\d*(>>|>|<)&?/, ""); // redirections such as 2>/dev/null
  const eq = w.indexOf("=");
  if (eq >= 0 && (w.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) w = w.slice(eq + 1);
  if (!w || w.includes("://")) return null;
  if (w === "~" || w.startsWith("~/") || w.startsWith("$HOME") || w.startsWith("${HOME}")) return w;
  if (w.startsWith("/")) {
    const first = w.split("/")[1] ?? "";
    return w === "/" || FILESYSTEM_ROOTS.includes(first) ? w : null;
  }
  if (/(^|\/)\.\.(\/|$)/.test(w)) return w;
  return null;
}

/**
 * REPORT ONLY (never voids): every path outside the workspace and the
 * allowlist that the agent named. File-tool paths are exact, including an
 * absolute Glob pattern or Grep glob. Bash paths are a heuristic: absolute
 * words under a filesystem root, "/" itself, "~" / $HOME words, and words
 * with "..", resolved against the workspace and any "cd" earlier in the same
 * command. The shell's working folder between Bash calls is assumed to be the
 * workspace (UNVERIFIED). Not seen: paths built at run time, paths inside
 * scripts, and symlinks.
 */
export function findPathsOutsideWorkspace(t: ParsedTranscript, opts: PathCheckOptions): PathViolation[] {
  const out: PathViolation[] = [];
  const ws = path.normalize(opts.workspaceRoot);
  for (const use of fileToolPaths(t)) {
    const resolved = path.resolve(ws, expandHome(use.path, opts.homeDir));
    if (!isAllowed(resolved, opts)) out.push({ tool: use.tool, path: use.path, resolved, line: use.line, via: "file-tool" });
  }
  for (const { command, line } of bashCommands(t)) {
    let cwd = ws;
    for (const words of shellSegments(command)) {
      if (words[0] === "cd") {
        const target = words[1] && words[1] !== "-" ? expandHome(words[1], opts.homeDir) : opts.homeDir;
        cwd = path.resolve(cwd, target);
        if (!isAllowed(cwd, opts)) out.push({ tool: "Bash", path: words[1] ?? "~", resolved: cwd, line, via: "bash" });
        continue;
      }
      for (const word of words) {
        const c = candidateFromWord(word);
        if (!c) continue;
        const resolved = path.resolve(cwd, expandHome(c, opts.homeDir));
        if (!isAllowed(resolved, opts)) out.push({ tool: "Bash", path: word, resolved, line, via: "bash" });
      }
    }
  }
  return out;
}

/** One line per path use, for the run log. */
export function describePathUses(v: PathViolation[]): string[] {
  return v.map((x) => `${x.tool} ${x.via === "bash" ? "word" : "path"} "${x.path}" -> ${x.resolved} (event ${x.line})`);
}

// ---------------------------------------------------------------------------
// 3. Configuration directory changes

/** Relative path -> content fingerprint (see snapshotDirectory). */
export type DirSnapshot = Record<string, string>;

/**
 * Files the CLI writes in normal use, relative to its configuration folder.
 * From code.claude.com/docs/en/claude-directory.md (application data), plus
 * the files a one-prompt `-p` run on 2.1.323 was seen to write in the smoke
 * test (docs/ISOLATION.md section 7). A run that uses tools may write more.
 */
export const CONFIG_ALLOWLIST = [
  ".claude.json",
  ".claude.json.backup*",
  // Timestamp the CLI writes when it clears old session files. Seen in the first real attempt.
  ".last-cleanup",
  "backups/**",
  "projects/*/*.jsonl",
  "projects/*/*/**",
  "file-history/**",
  "shell-snapshots/**",
  "session-env/**",
  "sessions/**",
  "tasks/**",
  "todos/**",
  "plans/**",
  "paste-cache/**",
  "history.jsonl",
  "stats-cache.json",
  "remote-settings.json",
  "remote-settings.json.synced-at",
  "policy-limits.json",
  "policy-limits.json.signature.json",
  "policy-limits.json.stamp.json",
  "cache/**",
  "statsig/**",
  "debug/**",
];

/**
 * The one exception to the denylist. The CLI queues usage rows for its own
 * built-in plugins here on every run (seen in the smoke test on 2.1.323).
 * Every other file under plugins/ is still a void.
 */
export const CONFIG_DENY_EXCEPTIONS = ["plugins/store/*_builtin-*.json"];

/** Always a void, even when an allow pattern also matches, unless CONFIG_DENY_EXCEPTIONS names the file. */
export const CONFIG_DENYLIST = [
  "settings.json",
  "settings.local.json",
  "**/CLAUDE.md",
  "CLAUDE.md",
  "projects/*/memory/**",
  "agents/**",
  "commands/**",
  "skills/**",
  "plugins/**",
  "hooks/**",
  "output-styles/**",
  ".credentials.json",
];

/** Glob to RegExp: "**" crosses folders, "*" and "?" stay inside one. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export interface ConfigChange { path: string; kind: "added" | "removed" | "changed" }

export function diffSnapshots(before: DirSnapshot, after: DirSnapshot): ConfigChange[] {
  const out: ConfigChange[] = [];
  for (const p of Object.keys(after)) {
    if (!(p in before)) out.push({ path: p, kind: "added" });
    else if (before[p] !== after[p]) out.push({ path: p, kind: "changed" });
  }
  for (const p of Object.keys(before)) if (!(p in after)) out.push({ path: p, kind: "removed" });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function checkConfigDirChanges(
  before: DirSnapshot,
  after: DirSnapshot,
  opts: { allow?: string[]; deny?: string[] } = {},
): string | null {
  const allow = (opts.allow ?? CONFIG_ALLOWLIST).map(globToRegExp);
  const deny = (opts.deny ?? CONFIG_DENYLIST).map(globToRegExp);
  const except = CONFIG_DENY_EXCEPTIONS.map(globToRegExp);
  const bad = diffSnapshots(before, after).filter(
    (c) => !except.some((re) => re.test(c.path)) && (deny.some((re) => re.test(c.path)) || !allow.some((re) => re.test(c.path))),
  );
  if (bad.length === 0) return null;
  const shown = bad.slice(0, 10).map((c) => `${c.kind} ${c.path}`);
  return `configuration directory changed outside the allowlist: ${shown.join(", ")}${bad.length > 10 ? ", ..." : ""}`;
}

/**
 * .claude.json is allowlisted because the CLI rewrites it, but it can also
 * hold MCP servers and per-project tool permissions. This compares those keys.
 */
export const CLAUDE_JSON_GUARDED_KEYS = ["mcpServers", "enabledMcpjsonServers", "disabledMcpjsonServers", "allowedTools", "hooks", "env"];

/** True for undefined, null, "", [] and {}. An object with any key is not empty. */
function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

/**
 * Compares only non-empty values under the guarded keys. The CLI writes
 * empty ones (`allowedTools: []`, `mcpServers: {}`) in normal use, so an
 * empty value counts as absent.
 */
export function checkClaudeJsonKeys(before: unknown, after: unknown): string | null {
  const pick = (o: unknown): unknown => {
    if (Array.isArray(o)) {
      // Keep only elements that hold a guarded key somewhere. An array of plain
      // values (feature-flag lists and the like) must not count as a change.
      const kept = o.map(pick).filter((x) => x !== undefined && JSON.stringify(x) !== "{}" && JSON.stringify(x) !== "[]");
      return kept.length ? kept : undefined;
    }
    if (typeof o !== "object" || o === null) return undefined;
    const r: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (CLAUDE_JSON_GUARDED_KEYS.includes(k)) { if (!isEmptyValue(v)) r[k] = v; }
      else if (typeof v === "object" && v !== null) { const sub = pick(v); if (sub !== undefined && JSON.stringify(sub) !== "{}" && JSON.stringify(sub) !== "[]") r[k] = sub; }
    }
    return r;
  };
  const a = JSON.stringify(pick(before) ?? {});
  const b = JSON.stringify(pick(after) ?? {});
  return a === b ? null : `.claude.json changed a guarded key (${CLAUDE_JSON_GUARDED_KEYS.join(", ")})`;
}

// ---------------------------------------------------------------------------

export interface VoidCheckInput {
  transcript: ParsedTranscript;
  paths: PathCheckOptions;
  configBefore: DirSnapshot;
  configAfter: DirSnapshot;
  claudeJsonBefore?: unknown;
  claudeJsonAfter?: unknown;
}

export interface IsolationResult {
  /** Reasons to void the attempt. Empty means no void. */
  voids: string[];
  /** For the run log only. */
  report: {
    repoMentions: RepoMention[];
    pathsOutsideWorkspace: PathViolation[];
  };
}

/** Runs every isolation check: voids, plus the report for the run log. */
export function runIsolationChecks(input: VoidCheckInput): IsolationResult {
  const voids = [
    checkRepoAddressRequests(input.transcript),
    checkConfigDirChanges(input.configBefore, input.configAfter),
    input.claudeJsonBefore !== undefined || input.claudeJsonAfter !== undefined
      ? checkClaudeJsonKeys(input.claudeJsonBefore, input.claudeJsonAfter)
      : null,
  ].filter((r): r is string => r !== null);
  return {
    voids,
    report: {
      repoMentions: findRepoAddressMentions(input.transcript),
      pathsOutsideWorkspace: findPathsOutsideWorkspace(input.transcript, input.paths),
    },
  };
}
